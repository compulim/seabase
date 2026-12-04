/**
 * Commits all changes made since the last commit or rollback, returns `true` if there were changes, otherwise, `false`.
 *
 * The symbol is shared via the global registry, so multiple copies of this package and other libraries can implement
 * or consume the same protocol.
 */
const commitSymbol: unique symbol = Symbol.for('undoability.commit');

/**
 * Discards all changes made since the last commit or rollback, returns `true` if there were changes, otherwise, `false`.
 *
 * The symbol is shared via the global registry, so multiple copies of this package and other libraries can implement
 * or consume the same protocol.
 */
const rollbackSymbol: unique symbol = Symbol.for('undoability.rollback');

/** Undoable version of the object, read-writeable, use `[commitSymbol]()` or `[rollbackSymbol]()` to save or undo changes. */
type Undoable<T extends object = object> = T & {
  readonly [commitSymbol]: () => boolean;
  readonly [rollbackSymbol]: () => boolean;
};

type Key = string | symbol;

type UndoableState = {
  /** Committed keys which were deleted and then re-added since the last commit or rollback, they enumerate last. */
  readonly moved: Set<Key>;
  /** Changes made since the last commit or rollback, `DELETED` marks a deletion. */
  readonly overlay: Map<Key, unknown>;
  /** Committed values, it has no prototype and only contains own enumerable data properties. */
  readonly target: Record<Key, unknown>;
};

/** Marks a deleted property in the overlay, also returned by `read()` when the property does not exist. */
const DELETED = Symbol('DELETED');

/** Name which could lead to prototype pollution when the object is copied by userland (e.g. `Object.assign()`). */
const PROTO_KEY = '__proto__';

function assertKey(key: Key): void {
  if (key === PROTO_KEY || key === commitSymbol || key === rollbackSymbol) {
    throw new TypeError(`Cannot modify property ${JSON.stringify(String(key))}.`);
  }
}

function dataDescriptor(value: unknown): PropertyDescriptor {
  // Proxy invariant: properties which do not exist on the proxy target must be reported as configurable.
  return { configurable: true, enumerable: true, value, writable: true };
}

/** Returns the dirty value, or `DELETED` if the property does not exist. */
function read({ overlay, target }: UndoableState, key: Key): unknown {
  return overlay.has(key)
    ? overlay.get(key)
    : // The target has no prototype, "in" only checks own properties.
      key in target
      ? target[key]
      : DELETED;
}

/** Writes the dirty value, a deleted property which is re-added will be enumerated last, same as a plain object. */
function write({ moved, overlay }: UndoableState, key: Key, value: unknown): void {
  if (overlay.get(key) === DELETED) {
    // Only committed keys are marked as `DELETED`, re-inserting into the overlay moves the key to the end.
    overlay.delete(key);
    moved.add(key);
  }

  overlay.set(key, value);
}

/** Returns `true` if there were changes to discard, otherwise, `false`. */
function rollbackUndoable({ moved, overlay }: UndoableState): boolean {
  if (!overlay.size) {
    return false;
  }

  moved.clear();
  overlay.clear();

  return true;
}

/** Returns `true` if there were changes to commit, otherwise, `false`. */
function commitUndoable(state: UndoableState): boolean {
  const { moved, overlay, target } = state;

  for (const [key, value] of overlay) {
    // Moved keys are deleted before assignment, so they are enumerated in the same order as the dirty object.
    (value === DELETED || moved.has(key)) && delete target[key];

    // The target has no prototype and no setters, assignments always create or update own data properties.
    value === DELETED || (target[key] = value);
  }

  return rollbackUndoable(state);
}

/**
 * Creates an undoable object, own enumerable properties of `initial` will become the committed values.
 *
 * - The undoable object is a read-writeable object without prototype, all properties are own enumerable data properties.
 * - Reads are dirty, changes are saved to an overlay until `[commitSymbol]()` or `[rollbackSymbol]()` is called.
 * - Operations are exposed as `[commitSymbol]` and `[rollbackSymbol]`, they are not own properties of the object.
 * - State is kept in closures of each object, not in a module-level store, so multiple copies of this package can work
 *   on objects created by each other.
 * - The values are copied (shallowly) from `initial`, getters are evaluated once, `initial` is not referenced afterward.
 */
function createUndoable<T extends object>(initial?: T | undefined): Undoable<T> {
  const target: Record<Key, unknown> = Object.create(null);

  if (initial) {
    for (const key of Reflect.ownKeys(initial)) {
      if (Object.prototype.propertyIsEnumerable.call(initial, key)) {
        assertKey(key);

        target[key] = Reflect.get(initial, key);
      }
    }
  }

  const moved = new Set<Key>();
  const overlay = new Map<Key, unknown>();

  const commit = () => commitUndoable(state);
  const rollback = () => rollbackUndoable(state);

  // All property operations are trapped and routed to the overlay or the committed values, the target is never modified
  // by the proxy, so all properties on the target stay configurable and satisfy proxy invariants.
  const undoable: object = new Proxy(target, {
    defineProperty(_, key, descriptor) {
      assertKey(key);

      if ('get' in descriptor || 'set' in descriptor) {
        throw new TypeError('Accessor property is not supported, only data property can be defined.');
      } else if ((['configurable', 'enumerable', 'writable'] as const).some(name => descriptor[name] === false)) {
        throw new TypeError('Property must be configurable, enumerable, and writable.');
      }

      if ('value' in descriptor || read(state, key) === DELETED) {
        write(state, key, descriptor.value);
      }

      return true;
    },
    deleteProperty(_, key) {
      assertKey(key);

      key in target ? overlay.set(key, DELETED) : overlay.delete(key);

      return true;
    },
    get(_, key, receiver) {
      if (key === commitSymbol || key === rollbackSymbol) {
        // Objects inheriting from the undoable object (e.g. Object.create(undoable)) are not undoable objects.
        return receiver === undoable ? (key === commitSymbol ? commit : rollback) : undefined;
      }

      if (overlay.has(key)) {
        const value = overlay.get(key);

        return value === DELETED ? undefined : value;
      }

      return target[key];
    },
    getOwnPropertyDescriptor(_, key) {
      const value = read(state, key);

      return value === DELETED ? undefined : dataDescriptor(value);
    },
    has(_, key) {
      // Operations are reported as non-own properties, so `commitSymbol in object` can detect the protocol.
      return key === commitSymbol || key === rollbackSymbol || read(state, key) !== DELETED;
    },
    ownKeys() {
      const keys = Reflect.ownKeys(target);

      if (!overlay.size) {
        return keys;
      }

      const dirtyKeys = keys.filter(key => overlay.get(key) !== DELETED && !moved.has(key));
      let hasNewKey = false;

      for (const [key, value] of overlay) {
        if (value !== DELETED && (moved.has(key) || !(key in target))) {
          dirtyKeys.push(key);
          hasNewKey = true;
        }
      }

      if (!hasNewKey) {
        return dirtyKeys;
      }

      // Let the engine order the keys (integer-like keys first, then strings, then symbols) so the undoable object enumerates in the same order as after commit.
      const ordered: Record<Key, true> = Object.create(null);

      for (const key of dirtyKeys) {
        ordered[key] = true;
      }

      return Reflect.ownKeys(ordered);
    },
    preventExtensions() {
      throw new TypeError('Cannot prevent extensions on an undoable object.');
    },
    set(_, key, value) {
      assertKey(key);

      write(state, key, value);

      return true;
    },
    setPrototypeOf() {
      throw new TypeError('Cannot set prototype on an undoable object.');
    }
  });

  const state: UndoableState = { moved, overlay, target };

  return undoable as Undoable<T>;
}

export { commitSymbol, createUndoable, rollbackSymbol, type Undoable };
