type Amendment<T> = T & {
  /** Commits all changes in the overlay to the committed version and returns the committed object. */
  commit(): T;
  /** Discards all changes in the overlay and returns the committed object. */
  rollback(): T;
};

type VersionableState = {
  /** Custom properties (properties outside of declared members) of the committed version. */
  readonly customProperties: Map<string | symbol, unknown>;
  /** Keys deleted in the amending version. */
  readonly deletions: Set<string | symbol>;
  amendment: object | undefined;
  amending: boolean;
  /** Changes made in the amending version. */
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

function assertNotProtected(key: string | symbol): void {
  if (key === 'amend') {
    throw new TypeError('amend() cannot be modified.');
  } else if (DANGEROUS_KEYS.has(key)) {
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

function hasOwnCommitted({ customProperties, target }: VersionableState, key: string | symbol): boolean {
  return Object.prototype.hasOwnProperty.call(target, key) || customProperties.has(key);
}

function ownKeysCommitted({ customProperties, target }: VersionableState): (string | symbol)[] {
  const keys = new Set<string | symbol>(Reflect.ownKeys(target));

  for (const key of customProperties.keys()) {
    keys.add(key);
  }

  return Array.from(keys);
}

function getOwnPropertyDescriptorCommitted(
  { customProperties, target }: VersionableState,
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

function assertNotAmending(state: VersionableState, action: string): void {
  if (state.amending) {
    throw new TypeError(
      `Cannot ${action} on a versionable object while it is being amended, use the amendment returned by amend() instead.`
    );
  }
}

function assertAmending(state: VersionableState): void {
  if (!state.amending) {
    throw new TypeError('The amendment can only be used between amend() and commit()/rollback().');
  }
}

function rollback(state: VersionableState): object {
  assertAmending(state);

  state.deletions.clear();
  state.overlay.clear();
  state.amending = false;

  return state.proxy;
}

function commit(state: VersionableState): object {
  assertAmending(state);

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

function createAmendment(state: VersionableState): object {
  const { customProperties, deletions, overlay, target } = state;
  const commitFn = () => commit(state);
  const rollbackFn = () => rollback(state);

  // The amendment is backed by an empty object, all reads and writes are routed to the overlay or the committed version.
  return new Proxy(Object.create(null), {
    defineProperty(_, key, descriptor) {
      assertAmending(state);
      assertNotProtected(key);

      if ('get' in descriptor || 'set' in descriptor) {
        throw new TypeError('Accessor property cannot be defined on an amendment.');
      }

      deletions.delete(key);
      overlay.set(key, descriptor.value);

      return true;
    },
    deleteProperty(_, key) {
      assertAmending(state);
      assertNotProtected(key);

      overlay.delete(key);
      hasOwnCommitted(state, key) && deletions.add(key);

      return true;
    },
    get(_, key, receiver) {
      assertAmending(state);

      if (key === 'commit') {
        return commitFn;
      } else if (key === 'rollback') {
        return rollbackFn;
      } else if (deletions.has(key)) {
        return Reflect.get(Reflect.getPrototypeOf(target) || {}, key, receiver);
      } else if (overlay.has(key)) {
        return overlay.get(key);
      } else if (Reflect.has(target, key)) {
        // Getters will be called with the amendment as "this", so they will see dirty values.
        return Reflect.get(target, key, receiver);
      }

      return customProperties.get(key);
    },
    getOwnPropertyDescriptor(_, key) {
      assertAmending(state);

      if (deletions.has(key)) {
        return undefined;
      } else if (overlay.has(key)) {
        return { configurable: true, enumerable: true, value: overlay.get(key), writable: true };
      }

      const descriptor = getOwnPropertyDescriptorCommitted(state, key);

      // Proxy invariant: properties which do not exist on the backing object must be reported as configurable.
      return descriptor && { ...descriptor, configurable: true };
    },
    getPrototypeOf() {
      return Reflect.getPrototypeOf(target);
    },
    has(_, key) {
      assertAmending(state);

      if (key === 'commit' || key === 'rollback' || overlay.has(key)) {
        return true;
      } else if (deletions.has(key)) {
        return Reflect.has(Reflect.getPrototypeOf(target) || {}, key);
      }

      return Reflect.has(target, key) || customProperties.has(key);
    },
    ownKeys() {
      assertAmending(state);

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
      assertAmending(state);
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

          // Setters will be called with the amendment as "this", so they will write to the overlay.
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
      throw new TypeError('Cannot modify prototype of an amendment.');
    }
  });
}

/**
 * Versionable object with 2 versions: committed and amending.
 *
 * - Reading from the versionable object always returns the committed version (clean read).
 * - `amend()` returns an amendment, changes made to it are saved to an overlay and are only visible through the
 *   amendment (dirty read). The versionable object is not cloned.
 * - `commit()` applies the overlay to the committed version, every existing reference to the versionable object will
 *   see the changes. It returns the versionable object.
 * - `rollback()` discards the overlay and returns the versionable object.
 * - Properties outside of declared members (custom properties) are saved in a hash map.
 * - While amending, the versionable object is read-only.
 * - `amend()` cannot be modified, overridden, or deleted.
 * - Dangerous names (e.g. `__proto__`, `constructor`, `prototype`) cannot be set, defined, or deleted, and the
 *   prototype cannot be changed.
 *
 * Limitations:
 *
 * - Changes are shallow, nested objects are not versioned.
 * - Private members (`#member`) are not accessible through the amendment.
 */
class Versionable {
  static {
    Object.defineProperty(this.prototype, 'amend', { configurable: false, writable: false });
  }

  readonly #state: VersionableState;

  constructor() {
    if (Reflect.get(this, 'amend') !== Versionable.prototype.amend) {
      throw new TypeError('amend() cannot be overridden.');
    }

    const customProperties = new Map<string | symbol, unknown>();
    const amend = () => this.amend();
    const proxy: Versionable = new Proxy(this, {
      defineProperty(target, key, descriptor) {
        assertNotProtected(key);
        assertNotAmending(state, 'define property');

        customProperties.delete(key);

        return Reflect.defineProperty(target, key, descriptor);
      },
      deleteProperty(target, key) {
        assertNotProtected(key);
        assertNotAmending(state, 'delete property');

        if (Object.prototype.hasOwnProperty.call(target, key)) {
          return Reflect.deleteProperty(target, key);
        }

        customProperties.delete(key);

        return true;
      },
      get(target, key, receiver) {
        if (key === 'amend') {
          // "this" in prototype methods is the proxy, which does not have private members, route amend() to the target.
          return amend;
        }

        return Reflect.has(target, key) ? Reflect.get(target, key, receiver) : customProperties.get(key);
      },
      getOwnPropertyDescriptor(_, key) {
        return getOwnPropertyDescriptorCommitted(state, key);
      },
      has(target, key) {
        return Reflect.has(target, key) || customProperties.has(key);
      },
      ownKeys() {
        return ownKeysCommitted(state);
      },
      set(target, key, value, receiver) {
        assertNotProtected(key);
        assertNotAmending(state, 'set property');

        if (Reflect.has(target, key)) {
          return Reflect.set(target, key, value, receiver);
        }

        customProperties.set(key, value);

        return true;
      },
      setPrototypeOf() {
        throw new TypeError('Cannot modify prototype of a versionable object.');
      }
    });

    const state: VersionableState = (this.#state = {
      customProperties,
      deletions: new Set(),
      amendment: undefined,
      amending: false,
      overlay: new Map(),
      proxy,
      target: this
    });

    return proxy;
  }

  /**
   * Starts amending and returns an amendment.
   *
   * Changes made to the amendment are saved to an overlay until `commit()` or `rollback()` is called.
   */
  amend(): Amendment<this> {
    if (!(#state in this)) {
      throw new TypeError('amend() must be called on a versionable object.');
    }

    const state = this.#state;

    if (state.amending) {
      throw new TypeError('The versionable object is already being amended.');
    }

    state.amending = true;

    // The amendment is reused across amendments to avoid creating a new object every time.
    return (state.amendment ||= createAmendment(state)) as Amendment<this>;
  }
}

export { Versionable, type Amendment };
