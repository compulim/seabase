type Draft<T> = {
  // Key remapping keeps the mapped type homomorphic, so index signatures and modifiers of T are preserved.
  [K in keyof T as K extends 'commit' | 'draft' | 'rollback' ? never : K]: T[K];
} & {
  /** Commits all changes in the overlay to the committed version and returns the committed object. */
  readonly commit: () => T;
  /** A draft cannot be drafted again. */
  readonly draft: never;
  /** Discards all changes in the overlay and returns the committed object. */
  readonly rollback: () => T;
};

type CommittableState = {
  /** Custom properties (properties outside of declared members) of the committed version. */
  readonly customProperties: Map<string | symbol, unknown>;
  /** Keys deleted in the drafting version. */
  readonly deletions: Set<string | symbol>;
  draft: object | undefined;
  drafting: boolean;
  /** Changes made in the drafting version. */
  readonly overlay: Map<string | symbol, unknown>;
  readonly proxy: object;
  readonly target: object;
};

/** Names which could lead to prototype pollution or tampering with the object model. */
const DANGEROUS_KEYS: ReadonlySet<string | symbol> = Object.freeze(
  new Set<string | symbol>([
    '__defineGetter__',
    '__defineSetter__',
    '__lookupGetter__',
    '__lookupSetter__',
    '__proto__',
    'constructor',
    'hasOwnProperty',
    'isPrototypeOf',
    'propertyIsEnumerable',
    'prototype'
  ])
);

/** Methods provided by `Committable` and `Draft`, which cannot be modified. */
const RESERVED_METHODS: ReadonlySet<string | symbol> = Object.freeze(new Set(['commit', 'draft', 'rollback']));

function isDraftMethod(key: string | symbol): key is 'commit' | 'rollback' {
  return key === 'commit' || key === 'rollback';
}

function assertNotProtected(key: string | symbol): void {
  if (RESERVED_METHODS.has(key) || DANGEROUS_KEYS.has(key)) {
    throw new TypeError(`Cannot modify property ${JSON.stringify(String(key))}.`);
  }
}

function findPropertyDescriptor(target: object | null, key: string | symbol): PropertyDescriptor | undefined {
  for (; target; target = Reflect.getPrototypeOf(target)) {
    const descriptor = Reflect.getOwnPropertyDescriptor(target, key);

    if (descriptor) {
      return descriptor;
    }
  }

  return undefined;
}

function hasOwnCommitted({ customProperties, target }: CommittableState, key: string | symbol): boolean {
  return Object.prototype.hasOwnProperty.call(target, key) || customProperties.has(key);
}

function ownKeysCommitted({ customProperties, target }: CommittableState): (string | symbol)[] {
  const keys = new Set<string | symbol>(Reflect.ownKeys(target));

  for (const key of customProperties.keys()) {
    keys.add(key);
  }

  return Array.from(keys);
}

function getOwnPropertyDescriptorCommitted(
  { customProperties, target }: CommittableState,
  key: string | symbol
): PropertyDescriptor | undefined {
  const descriptor = Reflect.getOwnPropertyDescriptor(target, key);

  if (descriptor) {
    return descriptor;
  }

  if (customProperties.has(key)) {
    return { configurable: true, enumerable: true, value: customProperties.get(key), writable: true };
  }

  return undefined;
}

/** Returns the own property descriptor of the committed version, unless it is deleted in the draft. */
function getOwnDescriptorDrafting(state: CommittableState, key: string | symbol): PropertyDescriptor | undefined {
  return state.deletions.has(key) ? undefined : getOwnPropertyDescriptorCommitted(state, key);
}

function assertNotDrafting(state: CommittableState, action: string): void {
  if (state.drafting) {
    throw new TypeError(
      `Cannot ${action} on a committable object while it is being drafted, use the draft returned by draft() instead.`
    );
  }
}

function assertDrafting(state: CommittableState): void {
  if (!state.drafting) {
    throw new TypeError('The draft can only be used between draft() and commit()/rollback().');
  }
}

function rollback(state: CommittableState): object {
  assertDrafting(state);

  state.deletions.clear();
  state.overlay.clear();
  state.drafting = false;

  return state.proxy;
}

function commit(state: CommittableState): object {
  assertDrafting(state);

  const { customProperties, deletions, overlay, target } = state;

  for (const key of deletions) {
    if (Object.prototype.hasOwnProperty.call(target, key)) {
      Reflect.deleteProperty(target, key);
    } else {
      customProperties.delete(key);
    }
  }

  for (const [key, value] of overlay) {
    if (Reflect.has(target, key)) {
      Reflect.set(target, key, value);
    } else {
      customProperties.set(key, value);
    }
  }

  return rollback(state);
}

function createDraft(state: CommittableState): object {
  const { customProperties, deletions, overlay, target } = state;
  const commitFn = () => commit(state);
  const rollbackFn = () => rollback(state);

  // The draft is backed by an empty object, all reads and writes are routed to the overlay or the committed version.
  return new Proxy(Object.create(null), {
    defineProperty(_, key, descriptor) {
      assertDrafting(state);
      assertNotProtected(key);

      if ('get' in descriptor || 'set' in descriptor) {
        throw new TypeError('Accessor property cannot be defined on a draft.');
      }

      // On commit, the value will be assigned to the committed version, attributes cannot be changed.
      // Reject before modifying the overlay, so a failed operation will not be committed.
      const existing = getOwnDescriptorDrafting(state, key);
      const attributes = existing || { configurable: true, enumerable: true, writable: true };

      if (
        existing?.get ||
        existing?.set ||
        !attributes.writable ||
        descriptor.configurable === false ||
        (['enumerable', 'writable'] as const).some(name => name in descriptor && descriptor[name] !== attributes[name])
      ) {
        return false;
      }

      if ('value' in descriptor || !existing) {
        deletions.delete(key);
        overlay.set(key, descriptor.value);
      }

      return true;
    },
    deleteProperty(_, key) {
      assertDrafting(state);
      assertNotProtected(key);

      // Reject before modifying the overlay, non-configurable properties cannot be deleted on commit.
      if (getOwnDescriptorDrafting(state, key)?.configurable === false) {
        return false;
      }

      overlay.delete(key);
      hasOwnCommitted(state, key) && deletions.add(key);

      return true;
    },
    get(_, key, receiver) {
      assertDrafting(state);

      if (key === 'commit') {
        return commitFn;
      } else if (key === 'rollback') {
        return rollbackFn;
      } else if (key === 'draft') {
        // draft() is only available on the committable object.
        return undefined;
      } else if (deletions.has(key)) {
        return Reflect.get(Reflect.getPrototypeOf(target) || {}, key, receiver);
      } else if (overlay.has(key)) {
        return overlay.get(key);
      } else if (Reflect.has(target, key)) {
        // Getters will be called with the draft as "this", so they will see dirty values.
        return Reflect.get(target, key, receiver);
      }

      return customProperties.get(key);
    },
    getOwnPropertyDescriptor(_, key) {
      assertDrafting(state);

      if (deletions.has(key)) {
        return undefined;
      } else if (overlay.has(key)) {
        const existing = getOwnPropertyDescriptorCommitted(state, key);

        // Preserve enumerability of the committed property, so drafting a value will not expose hidden fields.
        return {
          configurable: true,
          enumerable: existing ? !!existing.enumerable : true,
          value: overlay.get(key),
          writable: true
        };
      }

      const descriptor = getOwnPropertyDescriptorCommitted(state, key);

      // Proxy invariant: properties which do not exist on the backing object must be reported as configurable.
      return descriptor && { ...descriptor, configurable: true };
    },
    getPrototypeOf() {
      return Reflect.getPrototypeOf(target);
    },
    has(_, key) {
      assertDrafting(state);

      if (key === 'commit' || key === 'rollback' || overlay.has(key)) {
        return true;
      } else if (key === 'draft') {
        return false;
      } else if (deletions.has(key)) {
        return Reflect.has(Reflect.getPrototypeOf(target) || {}, key);
      }

      return Reflect.has(target, key) || customProperties.has(key);
    },
    ownKeys() {
      assertDrafting(state);

      const keys = new Set(ownKeysCommitted(state).filter(key => !deletions.has(key)));

      for (const key of overlay.keys()) {
        keys.add(key);
      }

      return Array.from(keys);
    },
    preventExtensions() {
      return false;
    },
    set(_, key, value, receiver) {
      assertDrafting(state);
      assertNotProtected(key);

      const descriptor = deletions.has(key)
        ? findPropertyDescriptor(Reflect.getPrototypeOf(target), key)
        : overlay.has(key)
          ? undefined
          : findPropertyDescriptor(target, key);

      if (descriptor) {
        if (descriptor.get || descriptor.set) {
          if (!descriptor.set) {
            return false;
          }

          // Setters will be called with the draft as "this", so they will write to the overlay.
          descriptor.set.call(receiver, value);

          return true;
        } else if (!descriptor.writable) {
          return false;
        }
      }

      deletions.delete(key);
      overlay.set(key, value);

      return true;
    },
    setPrototypeOf() {
      throw new TypeError('Cannot modify prototype of a draft.');
    }
  });
}

/**
 * Committable object with 2 versions: committed and drafting.
 *
 * - Reading from the committable object always returns the committed version (clean read).
 * - `draft()` returns a draft, changes made to it are saved to an overlay and are only visible through the
 *   draft (dirty read). The committable object is not cloned.
 * - `commit()` applies the overlay to the committed version, every existing reference to the committable object will
 *   see the changes. It returns the committable object.
 * - `rollback()` discards the overlay and returns the committable object.
 * - Properties outside of declared members (custom properties) are saved in a hash map.
 * - `new Committable(initial)` uses own enumerable properties of `initial` as the base values, the object is not
 *   referenced afterward.
 * - While drafting, the committable object is read-only.
 * - `draft()`, and `commit()`/`rollback()` of the draft, cannot be modified, overridden, or deleted.
 * - `commit` and `rollback` are reserved for the draft: they cannot be set on the committable object, and reading them
 *   from the committable object returns `undefined`.
 * - `draft` is reserved for the committable object: reading it from the draft returns `undefined`.
 * - `draft()`, `commit()`, and `rollback()` are not enumerable.
 * - Dangerous names (e.g. `__proto__`, `constructor`, `prototype`) cannot be set, defined, or deleted, and the
 *   prototype cannot be changed.
 *
 * Limitations:
 *
 * - Changes are shallow, nested objects are not versioned.
 * - Private members (`#member`) are not accessible through the draft.
 */
class CommittableBase {
  static {
    Object.defineProperty(this.prototype, 'draft', {
      configurable: false,
      enumerable: false,
      value: function draft(this: CommittableBase) {
        return CommittableBase.#draft(this);
      },
      writable: false
    });
  }

  /** Only available on the draft. */
  declare readonly commit: never;

  /**
   * Starts drafting and returns a draft.
   *
   * Changes made to the draft are saved to an overlay until `commit()` or `rollback()` is called.
   */
  declare readonly draft: () => Draft<this>;

  /** Only available on the draft. */
  declare readonly rollback: never;

  readonly #state: CommittableState;

  constructor(initial?: object | undefined) {
    if (Reflect.get(this, 'draft') !== CommittableBase.prototype.draft) {
      throw new TypeError('draft() cannot be overridden.');
    } else if (Reflect.has(this, 'commit') || Reflect.has(this, 'rollback')) {
      throw new TypeError('commit() and rollback() are reserved for the draft and cannot be declared.');
    }

    const customProperties = new Map<string | symbol, unknown>();
    const draft = () => this.draft();
    const proxy: CommittableBase = new Proxy(this, {
      defineProperty(target, key, descriptor) {
        assertNotProtected(key);
        assertNotDrafting(state, 'define property');

        customProperties.delete(key);

        return Reflect.defineProperty(target, key, descriptor);
      },
      deleteProperty(target, key) {
        assertNotProtected(key);
        assertNotDrafting(state, 'delete property');

        if (Object.prototype.hasOwnProperty.call(target, key)) {
          return Reflect.deleteProperty(target, key);
        }

        customProperties.delete(key);

        return true;
      },
      get(target, key, receiver) {
        if (key === 'draft') {
          // "this" in prototype methods is the proxy, which does not have private members, route draft() to the target.
          return draft;
        } else if (isDraftMethod(key)) {
          // commit() and rollback() are only available on the draft.
          return undefined;
        }

        return Reflect.has(target, key) ? Reflect.get(target, key, receiver) : customProperties.get(key);
      },
      getOwnPropertyDescriptor(_, key) {
        return isDraftMethod(key) ? undefined : getOwnPropertyDescriptorCommitted(state, key);
      },
      has(target, key) {
        return !isDraftMethod(key) && (Reflect.has(target, key) || customProperties.has(key));
      },
      ownKeys() {
        return ownKeysCommitted(state).filter(key => !isDraftMethod(key));
      },
      preventExtensions() {
        // Custom properties are not on the target, preventing extensions would break proxy invariants.
        return false;
      },
      set(target, key, value, receiver) {
        assertNotProtected(key);
        assertNotDrafting(state, 'set property');

        if (Reflect.has(target, key)) {
          return Reflect.set(target, key, value, receiver);
        }

        customProperties.set(key, value);

        return true;
      },
      setPrototypeOf() {
        throw new TypeError('Cannot modify prototype of a committable object.');
      }
    });

    const state: CommittableState = (this.#state = {
      customProperties,
      deletions: new Set(),
      draft: undefined,
      drafting: false,
      overlay: new Map(),
      proxy,
      target: this
    });

    if (initial) {
      for (const key of Reflect.ownKeys(initial)) {
        // Same as setting the property on the committable object, dangerous names and reserved methods will throw.
        Object.prototype.propertyIsEnumerable.call(initial, key) &&
          Reflect.set(proxy, key, Reflect.get(initial, key), proxy);
      }
    }

    return proxy;
  }

  static #draft<T extends CommittableBase>(committable: T): Draft<T> {
    if (!(#state in committable)) {
      throw new TypeError('draft() must be called on a committable object.');
    }

    const state = committable.#state;

    if (state.drafting) {
      throw new TypeError('The committable object is already being drafted.');
    }

    state.drafting = true;

    // The draft is reused across drafts to avoid creating a new object every time.
    return (state.draft ||= createDraft(state)) as Draft<T>;
  }
}

type Committable<T extends object = object> = CommittableBase & T;

type CommittableConstructor = {
  /** Creates a committable object, own enumerable properties of `initial` will become the base values. */
  new <T extends object = object>(initial?: T | undefined): Committable<T>;
  readonly prototype: CommittableBase;
};

// Classes cannot extend their type parameter, so the constructor is retyped to merge the initial values into the instance type.
const Committable = CommittableBase as CommittableConstructor;

export { Committable, type Draft };
