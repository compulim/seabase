// Namespace import so operations read as `undoableSet[Symbol.checkpoint]()`.
// eslint-disable-next-line import/no-namespace
import * as Symbol from './symbol.ts';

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

/** The value must not be in the dirty set. */
function addValue<T>({ moved, overlay, set, target }: UndoableSetState<T>, value: T): void {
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

function clearValues<T>({ moved, overlay, set, target }: UndoableSetState<T>): void {
  moved.clear();
  overlay.clear();

  for (const value of target) {
    overlay.set(value, DELETED);
  }

  setClear.call(set);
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
 * Undoable version of the `Set`, read-writeable, use `[Symbol.checkpoint]()` or `[Symbol.restore]()` to save or discard
 * changes. Values of `initial` will become the checkpointed values.
 *
 * - The undoable set is a genuine `Set` instance, all `Set` members (e.g. `has()`, `size`, iterators, `union()`) work
 *   on the dirty values.
 * - Changes made via `add()`, `delete()`, and `clear()` are dirty until `[Symbol.checkpoint]()` or `[Symbol.restore]()`
 *   is called.
 * - Bookkeeping is allocated on the first change, an unmodified set costs the same as a `Set`.
 * - No properties can be added and the prototype cannot be changed, only `Set` members and the operations are allowed.
 *   Subclasses should call `Object.preventExtensions(this)` at the end of their constructor.
 * - Operations are exposed as `[Symbol.checkpoint]` and `[Symbol.restore]` on the shared frozen prototype.
 * - State is kept in private fields of each set, not in a module-level store, so multiple copies of this package can
 *   work on sets created by each other.
 * - Calling `Set.prototype.add/delete/clear` directly on the undoable set bypasses change tracking and is not supported.
 */
class UndoableSet<T> extends Set<T> {
  constructor(initial?: Iterable<T> | null | undefined) {
    // `Set` constructor calls `this.add()`, populate after super() so initial values are checkpointed values.
    super();

    if (initial) {
      for (const value of initial) {
        setAdd.call(this, value);
      }
    }

    // Subclasses add their own private fields after this constructor returns, they should prevent extensions themselves.
    new.target === UndoableSet && Object.preventExtensions(this);
  }

  /** Allocated on the first change, until then, the dirty values are the checkpointed values. */
  #state: UndoableSetState<T> | undefined;

  static {
    // Same as `Set.prototype`, methods are not enumerable. No methods can be overwritten.
    Object.freeze(this.prototype);
  }

  #getOrCreateState(): UndoableSetState<T> {
    // No changes are pending before the state is created, the dirty values are the checkpointed values.
    return (this.#state ??= { moved: new Set(), overlay: new Map(), set: this, target: new Set(this) });
  }

  override add(value: T): this {
    // Accessing the private field throws TypeError if the receiver is not an undoable set.
    this.#state;

    setHas.call(this, value) || addValue(this.#getOrCreateState(), value);

    return this;
  }

  override clear(): void {
    this.#state;

    // An empty dirty set means all checkpointed values are already deleted.
    this.size && clearValues(this.#getOrCreateState());
  }

  override delete(value: T): boolean {
    this.#state;

    return setHas.call(this, value) && deleteValue(this.#getOrCreateState(), value);
  }

  /** Saves changes made since the last checkpoint or restore, returns `true` if there were changes, otherwise, `false`. */
  [Symbol.checkpoint](): boolean {
    const state = this.#state;

    return !!state && checkpointUndoableSet(state);
  }

  /** Discards changes made since the last checkpoint or restore, returns `true` if there were changes, otherwise, `false`. */
  [Symbol.restore](): boolean {
    const state = this.#state;

    return !!state && restoreUndoableSet(state);
  }
}

/** Creates an undoable `Set`, values of `initial` will become the checkpointed values. Same as `new UndoableSet(initial)`. */
function createUndoableSet<T>(initial?: Iterable<T> | null | undefined): UndoableSet<T> {
  return new UndoableSet(initial);
}

export { createUndoableSet, UndoableSet };
