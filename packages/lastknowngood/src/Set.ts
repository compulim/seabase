import { Journal, type NativeOperations } from './journal.ts';
import { checkpoint, hasChanges, isLocked, lock, restore, unlock } from './symbol.ts';

// Original methods are used to modify the internal slot of the set, bypassing the overrides.
const { add: setAdd, clear: setClear, delete: setDelete, forEach: setForEach, has: setHas } = Set.prototype;

/** Values of a set are stored as keys of the journal, the value of every key is `true`. */
const operations: NativeOperations<unknown, true> = {
  clear: store => setClear.call(store),
  delete: (store, key) => setDelete.call(store, key),
  forEach: (store, callback) => setForEach.call(store, value => callback(true, value)),
  get: () => true,
  has: (store, key) => setHas.call(store, key),
  set: (store, key) => setAdd.call(store, key)
};

/**
 * `Set` with checkpoint and restore, iteration order is not kept on restore. Values of `initial` become the
 * checkpointed values.
 *
 * - It is a genuine `Set`, all `Set` members work on the current values.
 * - Changes made via `add()`, `delete()`, and `clear()` are tracked until `checkpoint()` or `restore()` is called.
 * - Iteration order is same as a native `Set`, except after `restore()`: checkpointed values which were deleted are
 *   restored to the end. Use `OrderedSet` to bring back the checkpointed order.
 * - `checkpoint()` and `restore()` are O(changes), except `clear()` is O(n).
 * - Calling `Set.prototype.add/delete/clear` directly on the set bypasses change tracking and is not supported.
 * - It cannot be subclassed, constructing a subclass throws `TypeError`.
 */
class UnorderedSet<T> extends Set<T> {
  constructor(initial?: Iterable<T> | null | undefined) {
    // Values are not passed to `Set`, otherwise, it will call the overridden `add()` before the journal is ready.
    super();

    // Subclass could run code before the instance is fully initialized, or override members used by the constructor.
    if (
      new.target !== UnorderedSet &&
      // eslint-disable-next-line @typescript-eslint/no-use-before-define
      new.target !== OrderedSet &&
      // eslint-disable-next-line @typescript-eslint/no-use-before-define
      new.target !== StrictOrderedSet
    ) {
      throw new TypeError('UnorderedSet, OrderedSet, and StrictOrderedSet cannot be subclassed.');
    }

    if (initial !== null && typeof initial !== 'undefined') {
      for (const value of initial) {
        setAdd.call(this, value);
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-use-before-define
    this.#journal = new Journal(this, operations as NativeOperations<T, true>, this instanceof OrderedSet);
  }

  #journal: Journal<T, true>;

  override add(value: T): this {
    this.#journal.write(value, true);

    return this;
  }

  override clear(): void {
    this.#journal.removeAll();
  }

  override delete(value: T): boolean {
    return this.#journal.remove(value);
  }

  override entries(): SetIterator<[T, T]> {
    this.#journal.reorder();

    return super.entries();
  }

  override forEach(callbackfn: (value: T, value2: T, set: Set<T>) => void, thisArg?: unknown): void {
    this.#journal.reorder();
    super.forEach(callbackfn, thisArg);
  }

  override keys(): SetIterator<T> {
    this.#journal.reorder();

    return super.keys();
  }

  override values(): SetIterator<T> {
    this.#journal.reorder();

    return super.values();
  }

  override [Symbol.iterator](): SetIterator<T> {
    this.#journal.reorder();

    return super[Symbol.iterator]();
  }

  // Results of these set methods are ordered by this set.
  override difference<U>(other: ReadonlySetLike<U>): Set<T> {
    this.#journal.reorder();

    return super.difference(other);
  }

  override intersection<U>(other: ReadonlySetLike<U>): Set<T & U> {
    this.#journal.reorder();

    return super.intersection(other);
  }

  override symmetricDifference<U>(other: ReadonlySetLike<U>): Set<T | U> {
    this.#journal.reorder();

    return super.symmetricDifference(other);
  }

  override union<U>(other: ReadonlySetLike<U>): Set<T | U> {
    this.#journal.reorder();

    return super.union(other);
  }

  // These set methods may call `has()` of the other set in the order of this set, the call order is observable.
  override isDisjointFrom(other: ReadonlySetLike<unknown>): boolean {
    this.#journal.reorder();

    return super.isDisjointFrom(other);
  }

  override isSubsetOf(other: ReadonlySetLike<unknown>): boolean {
    this.#journal.reorder();

    return super.isSubsetOf(other);
  }

  override isSupersetOf(other: ReadonlySetLike<unknown>): boolean {
    this.#journal.reorder();

    return super.isSupersetOf(other);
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
    this instanceof StrictOrderedSet && this.#journal.reorder();
  }

  [unlock](): void {
    this.#journal.unlock();
  }
}

/**
 * `Set` with checkpoint and restore, iteration order is kept on restore. Values of `initial` become the checkpointed
 * values.
 *
 * Same as `UnorderedSet`, except the checkpointed order is brought back after `restore()`. To do so, keys of the last
 * checkpoint are kept (more memory), and if needed, the order is fixed on the next iteration (O(n)).
 */
class OrderedSet<T> extends UnorderedSet<T> {}

/**
 * `Set` with checkpoint and restore, iteration order is kept on restore. Values of `initial` become the checkpointed
 * values.
 *
 * Same as `OrderedSet`, except the order is fixed eagerly on `restore()` (O(n) if order changed), so native readers
 * bypassing overridden methods (e.g. `structuredClone()`) also see the checkpointed order.
 */
class StrictOrderedSet<T> extends OrderedSet<T> {}

for (const key of [
  'difference',
  'intersection',
  'isDisjointFrom',
  'isSubsetOf',
  'isSupersetOf',
  'symmetricDifference',
  'union'
] as const) {
  // Only override members supported by the platform, so the set has the same shape as a native set.
  Object.prototype.hasOwnProperty.call(Set.prototype, key) || Reflect.deleteProperty(UnorderedSet.prototype, key);
}

export { OrderedSet, StrictOrderedSet, UnorderedSet };
