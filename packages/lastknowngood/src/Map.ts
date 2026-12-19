import { Journal, type NativeOperations } from './journal.ts';
import { checkpoint, hasChanges, isLocked, lock, restore, unlock } from './symbol.ts';

// Original methods are used to modify the internal slot of the map, bypassing the overrides.
const {
  clear: mapClear,
  delete: mapDelete,
  forEach: mapForEach,
  get: mapGet,
  has: mapHas,
  set: mapSet
} = Map.prototype;

const operations: NativeOperations<unknown, unknown> = {
  clear: store => mapClear.call(store),
  delete: (store, key) => mapDelete.call(store, key),
  forEach: (store, callback) => mapForEach.call(store, callback),
  get: (store, key) => mapGet.call(store, key),
  has: (store, key) => mapHas.call(store, key),
  set: (store, key, value) => mapSet.call(store, key, value)
};

/**
 * `Map` with checkpoint and restore, iteration order is not kept on restore. Entries of `initial` become the
 * checkpointed entries.
 *
 * - It is a genuine `Map`, all `Map` members work on the current entries.
 * - Changes made via `set()`, `delete()`, `clear()`, `getOrInsert()`, and `getOrInsertComputed()` are tracked until
 *   `checkpoint()` or `restore()` is called. `getOrInsert()` and `getOrInsertComputed()` are only available if the
 *   platform supports them.
 * - Iteration order is same as a native `Map`, except after `restore()`: checkpointed keys which were deleted are
 *   restored to the end. Use `OrderedMap` to bring back the checkpointed order.
 * - `checkpoint()` and `restore()` are O(changes), except `clear()` is O(n).
 * - Calling `Map.prototype.set/delete/clear` directly on the map bypasses change tracking and is not supported.
 * - It cannot be subclassed, constructing a subclass throws `TypeError`.
 */
class UnorderedMap<K, V> extends Map<K, V> {
  constructor(initial?: Iterable<readonly [K, V]> | null | undefined) {
    // Entries are not passed to `Map`, otherwise, it will call the overridden `set()` before the journal is ready.
    super();

    // Subclass could run code before the instance is fully initialized, or override members used by the constructor.
    if (
      new.target !== UnorderedMap &&
      // eslint-disable-next-line @typescript-eslint/no-use-before-define
      new.target !== OrderedMap &&
      // eslint-disable-next-line @typescript-eslint/no-use-before-define
      new.target !== StrictOrderedMap
    ) {
      throw new TypeError('UnorderedMap, OrderedMap, and StrictOrderedMap cannot be subclassed.');
    }

    if (initial !== null && typeof initial !== 'undefined') {
      for (const entry of initial) {
        if (Object(entry) !== entry) {
          throw new TypeError(`Iterator value ${String(entry)} is not an entry object`);
        }

        mapSet.call(this, entry[0], entry[1]);
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-use-before-define
    this.#journal = new Journal(this, operations as NativeOperations<K, V>, this instanceof OrderedMap);
  }

  #journal: Journal<K, V>;

  override clear(): void {
    this.#journal.removeAll();
  }

  override delete(key: K): boolean {
    return this.#journal.remove(key);
  }

  override entries(): MapIterator<[K, V]> {
    this.#journal.reorder();

    return super.entries();
  }

  override forEach(callbackfn: (value: V, key: K, map: Map<K, V>) => void, thisArg?: unknown): void {
    this.#journal.reorder();
    super.forEach(callbackfn, thisArg);
  }

  override getOrInsert(key: K, defaultValue: V): V {
    this.#journal.assertUnlocked();

    if (mapHas.call(this, key)) {
      return mapGet.call(this, key) as V;
    }

    this.#journal.write(key, defaultValue);

    return defaultValue;
  }

  override getOrInsertComputed(key: K, callback: (key: K) => V): V {
    if (typeof callback !== 'function') {
      throw new TypeError('Callback is not a function.');
    }

    // Throws before calling the callback.
    this.#journal.assertUnlocked();

    if (mapHas.call(this, key)) {
      return mapGet.call(this, key) as V;
    }

    // Same as `Map.prototype.getOrInsertComputed`, `-0` is normalized before calling the callback.
    const normalizedKey = (Object.is(key, -0) ? 0 : key) as K;
    const value = callback(normalizedKey);

    // The callback may have modified the map, the computed value always overwrites.
    this.#journal.write(normalizedKey, value);

    return value;
  }

  override keys(): MapIterator<K> {
    this.#journal.reorder();

    return super.keys();
  }

  override set(key: K, value: V): this {
    this.#journal.write(key, value);

    return this;
  }

  override values(): MapIterator<V> {
    this.#journal.reorder();

    return super.values();
  }

  override [Symbol.iterator](): MapIterator<[K, V]> {
    this.#journal.reorder();

    return super[Symbol.iterator]();
  }

  [checkpoint](): void {
    this.#journal.checkpoint();
  }

  [hasChanges](): boolean {
    return this.#journal.hasChanges();
  }

  [isLocked](): boolean {
    return this.#journal.isLocked();
  }

  [lock](): void {
    this.#journal.lock();
  }

  [restore](): void {
    this.#journal.restore();
    // eslint-disable-next-line @typescript-eslint/no-use-before-define
    this instanceof StrictOrderedMap && this.#journal.reorder();
  }

  [unlock](): void {
    this.#journal.unlock();
  }
}

/**
 * `Map` with checkpoint and restore, iteration order is kept on restore. Entries of `initial` become the checkpointed
 * entries.
 *
 * Same as `UnorderedMap`, except the checkpointed order is brought back after `restore()`. To do so, keys of the last
 * checkpoint are kept (more memory), and if needed, the order is fixed on the next iteration (O(n)).
 */
class OrderedMap<K, V> extends UnorderedMap<K, V> {}

/**
 * `Map` with checkpoint and restore, iteration order is kept on restore. Entries of `initial` become the checkpointed
 * entries.
 *
 * Same as `OrderedMap`, except the order is fixed eagerly on `restore()` (O(n) if order changed), so native readers
 * bypassing overridden methods (e.g. `structuredClone()`) also see the checkpointed order.
 */
class StrictOrderedMap<K, V> extends OrderedMap<K, V> {}

for (const key of ['getOrInsert', 'getOrInsertComputed'] as const) {
  // Only override members supported by the platform, so the map has the same shape as a native map.
  Object.prototype.hasOwnProperty.call(Map.prototype, key) || Reflect.deleteProperty(UnorderedMap.prototype, key);
}

export { OrderedMap, StrictOrderedMap, UnorderedMap };
