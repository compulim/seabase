// Namespace import so operations read as `undoableSet[Symbol.checkpoint]()`.
// eslint-disable-next-line import/no-namespace
import * as Symbol from './symbol.ts';

/** Undoable version of the `Set`, read-writeable, use `[Symbol.checkpoint]()` or `[Symbol.restore]()` to save or discard changes. */
type UndoableSet<T> = Set<T> & {
  readonly [Symbol.checkpoint]: () => boolean;
  readonly [Symbol.restore]: () => boolean;
};

type UndoableSetInit<T> = {
  /**
   * Called before a value is added via `add()`, throw to reject the value. Not called if the value already exists, or
   * when values are restored or checkpointed.
   */
  readonly onAdd?: ((value: T) => void) | undefined;
  /**
   * Called after a value is deleted via `delete()` or `clear()`. Not called if the value does not exist, or when values
   * are restored or checkpointed.
   */
  readonly onDelete?: ((value: T) => void) | undefined;
};

type UndoableSetState<T> = {
  /** Checkpointed values which were deleted and then re-added since the last checkpoint or restore, they enumerate last. */
  readonly moved: Set<T>;
  /** Changes made since the last checkpoint or restore, `ADDED` or `DELETED`. */
  readonly overlay: Map<T, typeof ADDED | typeof DELETED>;
  /** The dirty set, the values are stored in its internal slot. */
  readonly set: Set<T>;
  /** Checkpointed values. */
  readonly target: Set<T>;
};

/** Marks an added value in the overlay. */
const ADDED = globalThis.Symbol('ADDED');

/** Marks a deleted value in the overlay. */
const DELETED = globalThis.Symbol('DELETED');

// Original methods are used to modify the internal slot of the dirty set, bypassing the overrides.
const { add: setAdd, clear: setClear, delete: setDelete, has: setHas } = Set.prototype;

function addValue<T>(
  { moved, overlay, set, target }: UndoableSetState<T>,
  value: T,
  onAdd: ((value: T) => void) | undefined
): void {
  if (setHas.call(set, value)) {
    return;
  }

  onAdd?.(value);
  setAdd.call(set, value);

  if (overlay.get(value) === DELETED) {
    // Only checkpointed values are marked as `DELETED`, re-inserting into the overlay moves the value to the end.
    overlay.delete(value);
    moved.add(value);
    overlay.set(value, ADDED);
  } else if (!target.has(value)) {
    overlay.set(value, ADDED);
  }
}

function deleteValue<T>({ overlay, set, target }: UndoableSetState<T>, value: T): boolean {
  if (!setDelete.call(set, value)) {
    return false;
  }

  target.has(value) ? overlay.set(value, DELETED) : overlay.delete(value);

  return true;
}

function clearValues<T>(
  { moved, overlay, set, target }: UndoableSetState<T>,
  onDelete: ((value: T) => void) | undefined
): void {
  // Values are copied before clearing, so the callback can read the set.
  const deletedValues = onDelete && Array.from(set);

  moved.clear();
  overlay.clear();

  for (const value of target) {
    overlay.set(value, DELETED);
  }

  setClear.call(set);

  if (deletedValues) {
    for (const value of deletedValues) {
      onDelete?.(value);
    }
  }
}

/** Returns `true` if there were changes to discard, otherwise, `false`. */
function restoreUndoableSet<T>({ moved, overlay, set, target }: UndoableSetState<T>): boolean {
  if (!overlay.size) {
    return false;
  }

  let rebuild = !!moved.size;

  if (!rebuild) {
    for (const change of overlay.values()) {
      if (change === DELETED) {
        rebuild = true;
        break;
      }
    }
  }

  if (rebuild) {
    // Re-adding checkpointed values would change their order, rebuild the dirty set from the checkpointed values instead.
    setClear.call(set);

    for (const value of target) {
      setAdd.call(set, value);
    }
  } else {
    // Only new values were added, removing them restores the dirty set without changing the order.
    for (const value of overlay.keys()) {
      setDelete.call(set, value);
    }
  }

  moved.clear();
  overlay.clear();

  return true;
}

/** Returns `true` if there were changes to save, otherwise, `false`. */
function checkpointUndoableSet<T>(state: UndoableSetState<T>): boolean {
  const { moved, overlay, target } = state;

  if (!overlay.size) {
    return false;
  }

  for (const [value, change] of overlay) {
    // Moved values are deleted before adding, so they are enumerated in the same order as the dirty set.
    (change === DELETED || moved.has(value)) && target.delete(value);
    change === ADDED && target.add(value);
  }

  moved.clear();
  overlay.clear();

  return true;
}

/**
 * Creates an undoable `Set`, values of `initial` will become the checkpointed values.
 *
 * - The undoable set is a genuine `Set` instance, all `Set` members (e.g. `has()`, `size`, iterators, `union()`) work
 *   on the dirty values.
 * - Changes made via `add()`, `delete()`, and `clear()` are dirty until `[Symbol.checkpoint]()` or `[Symbol.restore]()`
 *   is called.
 * - No properties can be added and the prototype cannot be changed, only `Set` members and the operations are allowed.
 * - Operations are exposed as `[Symbol.checkpoint]` and `[Symbol.restore]`, they are not own properties of the set.
 * - State is kept in closures of each set, not in a module-level store, so multiple copies of this package can work on
 *   sets created by each other.
 * - Calling `Set.prototype.add/delete/clear` directly on the undoable set bypasses change tracking and is not supported.
 * - `init.onAdd` and `init.onDelete` are called when values are added or deleted, `onAdd` can throw to reject a value.
 */
function createUndoableSet<T>(
  initial?: Iterable<T> | null | undefined,
  init?: UndoableSetInit<T> | undefined
): UndoableSet<T> {
  const onAdd = init?.onAdd;
  const onDelete = init?.onDelete;
  const target = new Set<T>(initial);
  const set = new Set<T>(target);
  const state: UndoableSetState<T> = { moved: new Set<T>(), overlay: new Map(), set, target };

  function assertReceiver(receiver: unknown): void {
    if (receiver !== set) {
      throw new TypeError('Method called on incompatible receiver.');
    }
  }

  const methods = {
    add(this: unknown, value: T): Set<T> {
      assertReceiver(this);
      addValue(state, value, onAdd);

      return set;
    },
    clear(this: unknown): void {
      assertReceiver(this);
      clearValues(state, onDelete);
    },
    delete(this: unknown, value: T): boolean {
      assertReceiver(this);

      if (!deleteValue(state, value)) {
        return false;
      }

      onDelete?.(value);

      return true;
    },
    [Symbol.checkpoint](this: unknown): boolean {
      assertReceiver(this);

      return checkpointUndoableSet(state);
    },
    [Symbol.restore](this: unknown): boolean {
      assertReceiver(this);

      return restoreUndoableSet(state);
    }
  };

  const descriptors: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(methods);

  for (const key of Reflect.ownKeys(descriptors)) {
    // Same as `Set.prototype`, methods are not enumerable.
    (descriptors[key] as PropertyDescriptor).enumerable = false;
  }

  // Overrides are placed on a per-set frozen prototype, so the set itself has no own properties.
  const prototype = Object.freeze(Object.create(Set.prototype, descriptors));

  Object.setPrototypeOf(set, prototype);

  // No properties can be added, and the prototype cannot be changed.
  Object.preventExtensions(set);

  return set as UndoableSet<T>;
}

export { createUndoableSet, type UndoableSet, type UndoableSetInit };
