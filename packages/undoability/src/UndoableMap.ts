// Namespace import so operations read as `undoableMap[Symbol.checkpoint]()`.
// eslint-disable-next-line import/no-namespace
import * as Symbol from './symbol.ts';

type UndoableMapState<K, V> = {
  /** The dirty map (the undoable map itself), the entries are stored in its internal slot. */
  readonly map: Map<K, V>;
  /**
   * Checkpointed keys which were deleted and then re-set since the last checkpoint or restore, they enumerate last.
   *
   * Always empty if iteration order is not kept.
   */
  readonly moved: Set<K>;
  /** Changes made since the last checkpoint or restore, `ADDED`, `DELETED` or `UPDATED`. */
  readonly overlay: Map<K, typeof ADDED | typeof DELETED | typeof UPDATED>;
  /** Keeps the iteration order on restore, otherwise, restore is always O(changes). */
  readonly ordered: boolean;
  /** Checkpointed entries. */
  readonly target: Map<K, V>;
};

/** Marks an added key in the overlay. */
const ADDED = globalThis.Symbol('ADDED');

/** Marks a deleted key in the overlay. */
const DELETED = globalThis.Symbol('DELETED');

/** Marks a checkpointed key with a changed value in the overlay, the key keeps its position. */
const UPDATED = globalThis.Symbol('UPDATED');

// Original methods are used to modify the internal slot of the dirty map, bypassing the overrides.
const { clear: mapClear, delete: mapDelete, get: mapGet, has: mapHas, set: mapSet } = Map.prototype;

function setEntry<K, V>({ map, moved, ordered, overlay, target }: UndoableMapState<K, V>, key: K, value: V): void {
  if (mapHas.call(map, key)) {
    if (Object.is(mapGet.call(map, key), value)) {
      return;
    }

    // Setting an existing key keeps its position.
    mapSet.call(map, key, value);

    const change = overlay.get(key);

    if (!change) {
      // Without a change, the key must be checkpointed.
      overlay.set(key, UPDATED);
    } else if (change === UPDATED && Object.is(target.get(key), value)) {
      // Value is set back to the checkpointed value.
      overlay.delete(key);
    }

    return;
  }

  mapSet.call(map, key, value);

  if (overlay.get(key) === DELETED) {
    if (!ordered) {
      // Only checkpointed keys are marked as `DELETED`, without keeping the order, re-setting it is an update.
      Object.is(target.get(key), value) ? overlay.delete(key) : overlay.set(key, UPDATED);

      return;
    }

    // Only checkpointed keys are marked as `DELETED`, re-inserting into the overlay moves the key to the end.
    overlay.delete(key);
    moved.add(key);
  }

  overlay.set(key, ADDED);
}

function deleteEntry<K, V>({ map, overlay, target }: UndoableMapState<K, V>, key: K): boolean {
  if (!mapDelete.call(map, key)) {
    return false;
  }

  target.has(key) ? overlay.set(key, DELETED) : overlay.delete(key);

  return true;
}

function clearEntries<K, V>({ map, moved, overlay, target }: UndoableMapState<K, V>): void {
  moved.clear();
  overlay.clear();

  for (const key of target.keys()) {
    overlay.set(key, DELETED);
  }

  mapClear.call(map);
}

/** Returns `true` if there were changes to discard, otherwise, `false`. */
function restoreUndoableMap<K, V>({ map, moved, ordered, overlay, target }: UndoableMapState<K, V>): boolean {
  if (!overlay.size) {
    return false;
  }

  let rebuild = !!moved.size;

  if (!rebuild && ordered) {
    for (const change of overlay.values()) {
      if (change === DELETED) {
        rebuild = true;
        break;
      }
    }
  }

  if (rebuild) {
    // Re-setting checkpointed keys would change their order, rebuild the dirty map from the checkpointed entries instead.
    mapClear.call(map);

    for (const [key, value] of target) {
      mapSet.call(map, key, value);
    }
  } else {
    // Only new keys were added or values were updated, restoring them in-place does not change the order.
    // If the order is not kept, deleted keys are re-set in-place too, they will enumerate last.
    for (const [key, change] of overlay) {
      change === ADDED ? mapDelete.call(map, key) : mapSet.call(map, key, target.get(key) as V);
    }
  }

  moved.clear();
  overlay.clear();

  return true;
}

/** Returns `true` if there were changes to save, otherwise, `false`. */
function checkpointUndoableMap<K, V>({ map, moved, overlay, target }: UndoableMapState<K, V>): boolean {
  if (!overlay.size) {
    return false;
  }

  for (const [key, change] of overlay) {
    if (change === DELETED) {
      target.delete(key);
    } else {
      // Moved keys are deleted before setting, so they are enumerated in the same order as the dirty map.
      moved.has(key) && target.delete(key);
      target.set(key, mapGet.call(map, key) as V);
    }
  }

  moved.clear();
  overlay.clear();

  return true;
}

/**
 * Undoable version of the `Map` which does not keep iteration order on restore, read-writeable, use
 * `[Symbol.checkpoint]()` or `[Symbol.restore]()` to save or discard changes. Entries of `initial` will become the
 * checkpointed entries.
 *
 * - The undoable map is a genuine `Map` instance, all `Map` members (e.g. `get()`, `size`, iterators) work on the
 *   dirty entries.
 * - Changes made via `set()`, `delete()`, `clear()`, `getOrInsert()`, and `getOrInsertComputed()` are dirty until
 *   `[Symbol.checkpoint]()` or `[Symbol.restore]()` is called.
 * - `getOrInsert()` and `getOrInsertComputed()` are only available if the platform supports them.
 * - Iteration order of `entries()`, `keys()`, `values()`, and `forEach()` is the same as a native `Map`: updating the
 *   value of an existing key keeps its position, deleting and re-setting a key moves it to the end. Checkpoint keeps
 *   the dirty order.
 * - Restore is always O(changes), iteration order is not kept: checkpointed keys which were deleted are restored to
 *   the end. Use `UndoableMap` to bring back the checkpointed order.
 * - Userland can only call `Map` members and the operations, getters/setters or other properties on the map are not
 *   supported. No properties can be added, the prototype cannot be changed, and the prototypes are frozen.
 * - Operations are exposed as `[Symbol.checkpoint]` and `[Symbol.restore]` on the prototype.
 * - State is kept in private fields of each map, not in a module-level store, so multiple copies of this package can
 *   work on maps created by each other. However, `instanceof` only works with the class from the same copy.
 * - Calling `Map.prototype.set/delete/clear` directly on the undoable map bypasses change tracking and is not supported.
 */
class UndoableUnorderedMap<K, V> extends Map<K, V> {
  constructor(initial?: Iterable<readonly [K, V]> | null | undefined) {
    // Entries are not passed to `Map`, otherwise, it will call the overridden `set()` before the state is ready.
    super();

    const target = new Map<K, V>(initial);

    for (const [key, value] of target) {
      mapSet.call(this, key, value);
    }

    this.#state = { map: this, moved: new Set(), ordered: this instanceof UndoableMap, overlay: new Map(), target };

    // No properties can be added, and the prototype cannot be changed.
    Object.preventExtensions(this);
  }

  #state: UndoableMapState<K, V>;

  override clear(): void {
    clearEntries(this.#state);
  }

  override delete(key: K): boolean {
    return deleteEntry(this.#state, key);
  }

  override getOrInsert(key: K, defaultValue: V): V {
    const state = this.#state;

    if (mapHas.call(this, key)) {
      return mapGet.call(this, key) as V;
    }

    setEntry(state, key, defaultValue);

    return defaultValue;
  }

  override getOrInsertComputed(key: K, callback: (key: K) => V): V {
    const state = this.#state;

    if (typeof callback !== 'function') {
      throw new TypeError('Callback is not a function.');
    }

    if (mapHas.call(this, key)) {
      return mapGet.call(this, key) as V;
    }

    // Same as `Map.prototype.getOrInsertComputed`, `-0` is normalized before calling the callback.
    const normalizedKey = (Object.is(key, -0) ? 0 : key) as K;
    const value = callback(normalizedKey);

    // The callback may have modified the map, the computed value always overwrites.
    setEntry(state, normalizedKey, value);

    return value;
  }

  override set(key: K, value: V): this {
    setEntry(this.#state, key, value);

    return this;
  }

  [Symbol.checkpoint](): boolean {
    return checkpointUndoableMap(this.#state);
  }

  [Symbol.restore](): boolean {
    return restoreUndoableMap(this.#state);
  }
}

/**
 * Undoable version of the `Map`, read-writeable, use `[Symbol.checkpoint]()` or `[Symbol.restore]()` to save or
 * discard changes. Entries of `initial` will become the checkpointed entries.
 *
 * Same as `UndoableUnorderedMap`, except restore also brings back the checkpointed order. To do so, restore rebuilds
 * the whole map (O(n)) if any checkpointed keys were deleted, otherwise, O(changes).
 */
class UndoableMap<K, V> extends UndoableUnorderedMap<K, V> {}

for (const key of ['getOrInsert', 'getOrInsertComputed'] as const) {
  // Only override members supported by the platform, so the undoable map has the same shape as a native map.
  Object.prototype.hasOwnProperty.call(Map.prototype, key) ||
    Reflect.deleteProperty(UndoableUnorderedMap.prototype, key);
}

// Overrides cannot be replaced.
Object.freeze(UndoableUnorderedMap.prototype);
Object.freeze(UndoableMap.prototype);

export { UndoableMap, UndoableUnorderedMap };
