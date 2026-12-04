// Namespace import so operations read as `undoable[Symbol.checkpoint]()`.
// eslint-disable-next-line import/no-namespace
import * as Symbol from './symbol.ts';

/** Undoable version of the object, read-writeable, use `[Symbol.checkpoint]()` or `[Symbol.restore]()` to save or discard changes. */
type UndoableObject<T extends object = object> = T & {
  readonly [Symbol.checkpoint]: () => boolean;
  readonly [Symbol.restore]: () => boolean;
};

type Key = string | symbol;

type UndoableObjectState = {
  /**
   * Order of keys when the first checkpointed key is deleted since the last checkpoint or restore, otherwise, `undefined`.
   *
   * A deleted key which is re-added will be enumerated last, the order is needed to put it back to its original position.
   */
  keysBeforeDelete: Key[] | undefined;
  /** Checkpointed values of properties changed since the last checkpoint or restore, `DELETED` marks a property which did not exist. */
  readonly revertLog: Map<Key, unknown>;
  /** Dirty values, it has no prototype and only contains own enumerable data properties. */
  readonly target: Record<Key, unknown>;
};

/** Marks a property which did not exist in the revert log. */
const DELETED = globalThis.Symbol('DELETED');

/** Name which could lead to prototype pollution when the object is copied by userland (e.g. `Object.assign()`). */
const PROTO_KEY = '__proto__';

function assertKey(key: Key): void {
  if (key === PROTO_KEY || key === Symbol.checkpoint || key === Symbol.restore) {
    throw new TypeError(`Cannot modify property ${JSON.stringify(String(key))}.`);
  }
}

/** Saves the checkpointed value to the revert log, only the first change since the last checkpoint or restore is saved. */
function log({ revertLog, target }: UndoableObjectState, key: Key): void {
  // The target has no prototype, "in" only checks own properties.
  revertLog.has(key) || revertLog.set(key, key in target ? target[key] : DELETED);
}

function write(state: UndoableObjectState, key: Key, value: unknown): void {
  log(state, key);

  // The target has no prototype and no setters, assignments always create or update own data properties.
  state.target[key] = value;
}

function remove(state: UndoableObjectState, key: Key): void {
  const { revertLog, target } = state;

  if (!(key in target)) {
    return;
  }

  if (!revertLog.has(key)) {
    // This is the first change to a checkpointed key, save the order before the key is moved.
    state.keysBeforeDelete ||= Reflect.ownKeys(target);
    revertLog.set(key, target[key]);
  } else if (revertLog.get(key) === DELETED) {
    // The key is added since the last checkpoint, deleting it reverts the change.
    revertLog.delete(key);
  } else {
    state.keysBeforeDelete ||= Reflect.ownKeys(target);
  }

  delete target[key];
}

/** Returns `true` if there were changes to save, otherwise, `false`. */
function checkpointUndoableObject(state: UndoableObjectState): boolean {
  const { revertLog } = state;

  if (!revertLog.size) {
    return false;
  }

  revertLog.clear();
  state.keysBeforeDelete = undefined;

  return true;
}

/** Returns `true` if there were changes to discard, otherwise, `false`. */
function restoreUndoableObject(state: UndoableObjectState): boolean {
  const { keysBeforeDelete, revertLog, target } = state;

  if (!revertLog.size) {
    return false;
  }

  if (keysBeforeDelete) {
    // A checkpointed key was deleted and re-adding it will put it last. Rebuild the object in the original order, so it
    // enumerates the same as before the changes.
    const entries: [Key, unknown][] = [];

    for (const key of keysBeforeDelete) {
      if (revertLog.has(key)) {
        const value = revertLog.get(key);

        // Keys added since the last checkpoint are not restored.
        value === DELETED || entries.push([key, value]);
      } else {
        entries.push([key, target[key]]);
      }
    }

    for (const key of Reflect.ownKeys(target)) {
      delete target[key];
    }

    for (const [key, value] of entries) {
      target[key] = value;
    }
  } else {
    // No checkpointed keys were deleted, updating values and deleting new keys will not change the order of other keys.
    for (const [key, value] of revertLog) {
      value === DELETED ? delete target[key] : (target[key] = value);
    }
  }

  revertLog.clear();
  state.keysBeforeDelete = undefined;

  return true;
}

/**
 * Creates an undoable object, own enumerable properties of `initial` will become the checkpointed values.
 *
 * Unlike `createUndoable()`, changes are written directly to the object and the checkpointed values are saved to a revert
 * log. Reads and enumerations are not penalized by pending changes, while `[Symbol.restore]()` applies the revert log.
 *
 * - The undoable object is a read-writeable object without prototype, all properties are own enumerable data properties.
 * - Reads are dirty, the revert log is kept until `[Symbol.checkpoint]()` or `[Symbol.restore]()` is called.
 * - Operations are exposed as `[Symbol.checkpoint]` and `[Symbol.restore]`, they are not own properties of the object.
 * - State is kept in closures of each object, not in a module-level store, so multiple copies of this package can work
 *   on objects created by each other.
 * - The values are copied (shallowly) from `initial`, getters are evaluated once, `initial` is not referenced afterward.
 */
function createUndoableObject<T extends object>(initial?: T | undefined): UndoableObject<T> {
  const target: Record<Key, unknown> = Object.create(null);

  if (initial) {
    for (const key of Reflect.ownKeys(initial)) {
      if (Object.prototype.propertyIsEnumerable.call(initial, key)) {
        assertKey(key);

        target[key] = Reflect.get(initial, key);
      }
    }
  }

  const state: UndoableObjectState = { keysBeforeDelete: undefined, revertLog: new Map(), target };

  const checkpoint = () => checkpointUndoableObject(state);
  const restore = () => restoreUndoableObject(state);

  // The target holds the dirty values, reads, `getOwnPropertyDescriptor` and `ownKeys` are forwarded to the target.
  // All properties on the target are configurable data properties, so they satisfy proxy invariants.
  const undoable: object = new Proxy(target, {
    defineProperty(_, key, descriptor) {
      assertKey(key);

      if ('get' in descriptor || 'set' in descriptor) {
        throw new TypeError('Accessor property is not supported, only data property can be defined.');
      } else if ((['configurable', 'enumerable', 'writable'] as const).some(name => descriptor[name] === false)) {
        throw new TypeError('Property must be configurable, enumerable, and writable.');
      }

      if ('value' in descriptor || !(key in target)) {
        write(state, key, descriptor.value);
      }

      return true;
    },
    deleteProperty(_, key) {
      assertKey(key);

      remove(state, key);

      return true;
    },
    get(_, key, receiver) {
      if (key === Symbol.checkpoint || key === Symbol.restore) {
        // Objects inheriting from the undoable object (e.g. Object.create(undoable)) are not undoable objects.
        return receiver === undoable ? (key === Symbol.checkpoint ? checkpoint : restore) : undefined;
      }

      return target[key];
    },
    has(_, key) {
      // Operations are reported as non-own properties, so `Symbol.checkpoint in object` can detect the protocol.
      return key === Symbol.checkpoint || key === Symbol.restore || key in target;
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

  return undoable as UndoableObject<T>;
}

export { createUndoableObject, type UndoableObject };
