// Type-only tags, they do not exist at runtime. They prevent a plain object from being passed as a committable or draft.
declare const committedTag: unique symbol;
declare const draftTag: unique symbol;

/** Committed version of the object, read-only, use `draft()` to modify it. */
type Committable2<T extends object = object> = Readonly<T> & { readonly [committedTag]: T };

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

/** Marks a deleted property in the overlay, also returned by `read()` when the property does not exist. */
const DELETED = Symbol('DELETED');

/** Name which could lead to prototype pollution when the object is copied by userland (e.g. `Object.assign()`). */
const PROTO_KEY = '__proto__';

/** Secrets of committable objects and drafts, they are not reachable from userland. */
const states = new WeakMap<object, CommittableState>();

function assertKey(key: Key): void {
  if (key === PROTO_KEY) {
    throw new TypeError(`Cannot modify property ${JSON.stringify(PROTO_KEY)}.`);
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
  if (overlay.has(key)) {
    return overlay.get(key);
  }

  // The target has no prototype, "in" only checks own properties.
  return key in target ? target[key] : DELETED;
}

function readOnly(action: string): () => never {
  return () => {
    throw new TypeError(`Cannot ${action} on a committed object, use draft() instead.`);
  };
}

function createCommitted(target: Record<Key, unknown>): object {
  // Reads are not trapped and go directly to the target. Only mutations and descriptors are trapped.
  return new Proxy(target, {
    defineProperty: readOnly('define property'),
    deleteProperty: readOnly('delete property'),
    getOwnPropertyDescriptor(target, key) {
      return key in target ? dataDescriptor(target[key], false) : undefined;
    },
    preventExtensions: readOnly('prevent extensions'),
    set: readOnly('set property'),
    setPrototypeOf: readOnly('set prototype')
  });
}

function createDraft(state: CommittableState): object {
  const { overlay, target } = state;

  // The draft is backed by an empty object, all reads and writes are routed to the overlay or the committed version.
  return new Proxy(Object.create(null), {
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
    get(_, key) {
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

      for (const [key, value] of overlay) {
        value === DELETED || key in target || draftKeys.push(key);
      }

      return draftKeys;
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
}

function getDraftingState(draft: object): CommittableState {
  const state = states.get(draft);

  if (!state || state.draft !== draft) {
    throw new TypeError('The argument must be a draft returned by draft().');
  }

  assertDrafting(state);

  return state;
}

/**
 * Creates a committable object, own enumerable properties of `initial` will become the base values.
 *
 * - The committable object is a read-only object without prototype, all properties are own enumerable data properties.
 * - The values are copied (shallowly) from `initial`, getters are evaluated once, `initial` is not referenced afterward.
 */
function createCommittable2<T extends object>(initial?: T | undefined): Committable2<T> {
  const target: Record<Key, unknown> = Object.create(null);

  if (initial) {
    for (const key of Reflect.ownKeys(initial)) {
      if (Object.prototype.propertyIsEnumerable.call(initial, key)) {
        assertKey(key);

        target[key] = Reflect.get(initial, key);
      }
    }
  }

  const committed = createCommitted(target);

  states.set(committed, { committed, draft: undefined, drafting: false, overlay: new Map(), target });

  return committed as Committable2<T>;
}

/**
 * Starts drafting and returns a draft.
 *
 * Changes made to the draft are saved to an overlay until `commit()` or `rollback()` is called.
 */
function draft<T extends object>(committable: Committable2<T>): Draft<T> {
  const state = states.get(committable);

  if (!state || state.committed !== committable) {
    throw new TypeError('The argument must be a committable object returned by createCommittable2().');
  } else if (state.drafting) {
    throw new TypeError('The committable object is already being drafted.');
  }

  state.drafting = true;

  if (!state.draft) {
    // The draft is reused across drafts to avoid creating a new object every time.
    states.set((state.draft = createDraft(state)), state);
  }

  return state.draft as Draft<T>;
}

/** Discards all changes in the overlay and returns the committable object. */
function rollback<T extends object>(draft: Draft<T>): Committable2<T> {
  const state = getDraftingState(draft);

  state.overlay.clear();
  state.drafting = false;

  return state.committed as Committable2<T>;
}

/** Commits all changes in the overlay to the committed version and returns the committable object. */
function commit<T extends object>(draft: Draft<T>): Committable2<T> {
  const { overlay, target } = getDraftingState(draft);

  for (const [key, value] of overlay) {
    // The target has no prototype and no setters, assignments always create or update own data properties.
    value === DELETED ? delete target[key] : (target[key] = value);
  }

  return rollback(draft);
}

export { commit, createCommittable2, draft, rollback, type Committable2, type Draft };
