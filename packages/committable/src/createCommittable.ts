// Type-only tags, they do not exist at runtime. They prevent a plain object from being passed as a committable or draft.
declare const committedTag: unique symbol;
declare const draftTag: unique symbol;

/** Committed version of the object, read-only, use `draft()` to modify it. */
type Committable<T extends object = object> = Readonly<T> & { readonly [committedTag]: T };

/** Drafting version of the object, use `commit()` or `rollback()` to end drafting. */
type Draft<T extends object = object> = T & { readonly [draftTag]: T };

type Key = string | symbol;

type CommittableState = {
  readonly committed: object;
  draft: object | undefined;
  drafting: boolean;
  /** Changes made in the drafting version, `DELETED` marks a deletion. */
  readonly overlay: Map<Key, unknown>;
  /** Values of the committed version, it has no prototype and only contains own enumerable data properties. */
  readonly target: Record<Key, unknown>;
};

/** Operations of a committable object, exposed via `INTERNALS`. */
type CommittedInternals = { readonly draft: () => object };

/** Operations of a draft, exposed via `INTERNALS`. */
type DraftInternals = { readonly commit: () => object; readonly rollback: () => object };

/** Marks a deleted property in the overlay, also returned by `read()` when the property does not exist. */
const DELETED = Symbol('DELETED');

/**
 * Exposes operations of committable objects and drafts.
 *
 * State is kept in closures of each object, not in a module-level store, so multiple copies of this package can work
 * on objects created by each other. The symbol is shared via the global registry and versioned by the protocol.
 *
 * The operations are bound to the object and are the same as the exported functions, they do not reveal the state.
 */
const INTERNALS = Symbol.for('@compulim/committable/createCommittable/internals@1');

/** Name which could lead to prototype pollution when the object is copied by userland (e.g. `Object.assign()`). */
const PROTO_KEY = '__proto__';

function assertKey(key: Key): void {
  if (key === PROTO_KEY || key === INTERNALS) {
    throw new TypeError(`Cannot modify property ${JSON.stringify(String(key))}.`);
  }
}

function assertDrafting(state: CommittableState): void {
  if (!state.drafting) {
    throw new TypeError('The draft can only be used between draft() and commit()/rollback().');
  }
}

function dataDescriptor(value: unknown, writable: boolean): PropertyDescriptor {
  // Proxy invariant: properties which do not exist on the proxy target must be reported as configurable.
  return { configurable: true, enumerable: true, value, writable };
}

/** Returns the value of the drafting version, or `DELETED` if the property does not exist. */
function read({ overlay, target }: CommittableState, key: Key): unknown {
  return overlay.has(key)
    ? overlay.get(key)
    : // The target has no prototype, "in" only checks own properties.
      key in target
      ? target[key]
      : DELETED;
}

function createAssertDraftFailCallback(action: string): () => never {
  return () => {
    throw new TypeError(`Cannot ${action} on a committed object, use draft() instead.`);
  };
}

function rollbackDraft(state: CommittableState): object {
  assertDrafting(state);

  state.overlay.clear();
  state.drafting = false;

  return state.committed;
}

function commitDraft(state: CommittableState): object {
  assertDrafting(state);

  const { overlay, target } = state;

  for (const [key, value] of overlay) {
    // The target has no prototype and no setters, assignments always create or update own data properties.
    value === DELETED ? delete target[key] : (target[key] = value);
  }

  return rollbackDraft(state);
}

function createDraft(state: CommittableState): object {
  const { overlay, target } = state;
  const internals: DraftInternals = Object.freeze({
    commit: () => commitDraft(state),
    rollback: () => rollbackDraft(state)
  });

  // The draft is backed by an empty object, all reads and writes are routed to the overlay or the committed version.
  const draft: object = new Proxy(Object.create(null), {
    defineProperty(_, key, descriptor) {
      assertDrafting(state);
      assertKey(key);

      if ('get' in descriptor || 'set' in descriptor) {
        throw new TypeError('Accessor property is not supported, only data property can be defined.');
      } else if ((['configurable', 'enumerable', 'writable'] as const).some(name => descriptor[name] === false)) {
        throw new TypeError('Property must be configurable, enumerable, and writable.');
      }

      if ('value' in descriptor || read(state, key) === DELETED) {
        overlay.set(key, descriptor.value);
      }

      return true;
    },
    deleteProperty(_, key) {
      assertDrafting(state);
      assertKey(key);

      key in target ? overlay.set(key, DELETED) : overlay.delete(key);

      return true;
    },
    get(_, key, receiver) {
      if (key === INTERNALS) {
        // Objects inheriting from the draft (e.g. Object.create(draft)) are not drafts.
        return receiver === draft ? internals : undefined;
      }

      assertDrafting(state);

      const value = read(state, key);

      return value === DELETED ? undefined : value;
    },
    getOwnPropertyDescriptor(_, key) {
      assertDrafting(state);

      const value = read(state, key);

      return value === DELETED ? undefined : dataDescriptor(value, true);
    },
    has(_, key) {
      assertDrafting(state);

      return read(state, key) !== DELETED;
    },
    ownKeys() {
      assertDrafting(state);

      const keys = Reflect.ownKeys(target);

      if (!overlay.size) {
        return keys;
      }

      const draftKeys = keys.filter(key => overlay.get(key) !== DELETED);
      let hasNewKey = false;

      for (const [key, value] of overlay) {
        if (value !== DELETED && !(key in target)) {
          draftKeys.push(key);
          hasNewKey = true;
        }
      }

      if (!hasNewKey) {
        return draftKeys;
      }

      // Let the engine order the keys (integer-like keys first, then strings, then symbols) so the draft enumerates in the same order as after commit.
      const ordered: Record<Key, true> = Object.create(null);

      for (const key of draftKeys) {
        ordered[key] = true;
      }

      return Reflect.ownKeys(ordered);
    },
    preventExtensions() {
      throw new TypeError('Cannot prevent extensions on a draft.');
    },
    set(_, key, value) {
      assertDrafting(state);
      assertKey(key);

      overlay.set(key, value);

      return true;
    },
    setPrototypeOf() {
      throw new TypeError('Cannot set prototype on a draft.');
    }
  });

  return draft;
}

/**
 * Creates a committable object, own enumerable properties of `initial` will become the base values.
 *
 * - The committable object is a read-only object without prototype, all properties are own enumerable data properties.
 * - The values are copied (shallowly) from `initial`, getters are evaluated once, `initial` is not referenced afterward.
 */
function createCommittable<T extends object>(initial?: T | undefined): Committable<T> {
  const target: Record<Key, unknown> = Object.create(null);

  if (initial) {
    for (const key of Reflect.ownKeys(initial)) {
      if (Object.prototype.propertyIsEnumerable.call(initial, key)) {
        assertKey(key);

        target[key] = Reflect.get(initial, key);
      }
    }
  }

  const internals: CommittedInternals = Object.freeze({
    draft: () => {
      if (state.drafting) {
        throw new TypeError('The committable object is already being drafted.');
      }

      state.drafting = true;

      // The draft is reused across drafts to avoid creating a new object every time.
      return (state.draft ||= createDraft(state));
    }
  });

  // Only mutations, descriptors, and reads are trapped, other operations go directly to the target.
  const committed: object = new Proxy(target, {
    defineProperty: createAssertDraftFailCallback('define property'),
    deleteProperty: createAssertDraftFailCallback('delete property'),
    get(target, key, receiver) {
      // Objects inheriting from the committable object (e.g. Object.create(committable)) are not committable objects.
      return key !== INTERNALS ? target[key] : receiver === committed ? internals : undefined;
    },
    getOwnPropertyDescriptor(target, key) {
      return key in target ? dataDescriptor(target[key], false) : undefined;
    },
    preventExtensions: createAssertDraftFailCallback('prevent extensions'),
    set: createAssertDraftFailCallback('set property'),
    setPrototypeOf: createAssertDraftFailCallback('set prototype')
  });

  const state: CommittableState = { committed, draft: undefined, drafting: false, overlay: new Map(), target };

  return committed as Committable<T>;
}

function getInternals<K extends keyof CommittedInternals | keyof DraftInternals>(
  object: unknown,
  name: K,
  message: string
): () => object {
  const internals = (object as { [INTERNALS]?: Partial<Record<K, unknown>> } | null | undefined)?.[INTERNALS];
  const fn = internals?.[name];

  if (typeof fn !== 'function') {
    throw new TypeError(message);
  }

  return fn as () => object;
}

/**
 * Starts drafting and returns a draft.
 *
 * Changes made to the draft are saved to an overlay until `commit()` or `rollback()` is called.
 */
function draft<T extends object>(committable: Committable<T>): Draft<T> {
  return getInternals(
    committable,
    'draft',
    'The argument must be a committable object returned by createCommittable().'
  )() as Draft<T>;
}

/** Commits all changes in the overlay to the committed version and returns the committable object. */
function commit<T extends object>(draft: Draft<T>): Committable<T> {
  return getInternals(draft, 'commit', 'The argument must be a draft returned by draft().')() as Committable<T>;
}

/** Discards all changes in the overlay and returns the committable object. */
function rollback<T extends object>(draft: Draft<T>): Committable<T> {
  return getInternals(draft, 'rollback', 'The argument must be a draft returned by draft().')() as Committable<T>;
}

export { commit, createCommittable, draft, rollback, type Committable, type Draft };
