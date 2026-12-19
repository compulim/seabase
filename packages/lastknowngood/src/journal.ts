/** Original methods of `Map` or `Set`, they modify the internal slot of the store, bypassing the overrides. */
type NativeOperations<K, V> = {
  clear(store: object): void;
  delete(store: object, key: K): void;
  forEach(store: object, callback: (value: V, key: K) => void): void;
  get(store: object, key: K): V;
  has(store: object, key: K): boolean;
  set(store: object, key: K, value: V): void;
};

/** Marks a key which did not exist at the last checkpoint. */
const ABSENT = Symbol('ABSENT');

/** Journal of a `Map` or `Set`, existing entries of the store become the checkpointed entries. */
class Journal<K, V> {
  constructor(store: object, operations: NativeOperations<K, V>, ordered: boolean) {
    this.#operations = operations;
    this.#store = store;

    if (ordered) {
      const order = (this.#order = new Set());

      this.#appended = new Set();
      operations.forEach(store, (_, key) => order.add(key));
    }
  }

  /**
   * Keys which were inserted (not updated) since the last checkpoint or restore, in insertion order.
   *
   * Only available if iteration order is kept on restore.
   */
  #appended: Set<K> | undefined;
  /** Modifications, checkpoint, and restore are disallowed. */
  #locked = false;
  /** Iteration order of the store is different from `#order` and must be fixed before the next iteration. */
  #needsReorder = false;
  #operations: NativeOperations<K, V>;
  /** Keys at the last checkpoint in iteration order, only available if iteration order is kept on restore. */
  #order: Set<K> | undefined;
  /** Values at the last checkpoint of keys which were changed since then, `ABSENT` marks a key which did not exist. */
  #original = new Map<K, V | typeof ABSENT>();
  /** The `Map` or `Set`, entries are stored in its internal slot. */
  #store: object;

  /** Throws if the journal is locked, must be called before any modifications. */
  assertUnlocked(): void {
    if (this.#locked) {
      throw new TypeError('Cannot modify a locked object, call unlock() first.');
    }
  }

  /** Returns `true` if there are changes since the last checkpoint or restore. */
  hasChanges(): boolean {
    return !!this.#original.size;
  }

  /** Returns `true` if modifications, checkpoint, and restore are disallowed. */
  isLocked(): boolean {
    return this.#locked;
  }

  /** Disallows modifications, checkpoint, and restore. Throws if there are changes since the last checkpoint or restore. */
  lock(): void {
    if (this.hasChanges()) {
      throw new TypeError('Cannot lock an object with unchecked changes, call checkpoint() or restore() first.');
    }

    this.#locked = true;
  }

  /** Allows modifications, checkpoint, and restore. */
  unlock(): void {
    this.#locked = false;
  }

  /** Saves the checkpointed value of the key, only on its first change since the last checkpoint or restore. */
  #save(key: K, value: V | typeof ABSENT): void {
    this.#original.has(key) || this.#original.set(key, value);
  }

  /** Inserts or updates the key, an existing key keeps its position. */
  write(key: K, value: V): void {
    this.assertUnlocked();

    const operations = this.#operations;
    const store = this.#store;

    if (operations.has(store, key)) {
      const current = operations.get(store, key);

      if (Object.is(current, value)) {
        return;
      }

      this.#save(key, current);
    } else {
      this.#save(key, ABSENT);
      this.#appended?.add(key);
    }

    operations.set(store, key, value);
  }

  /** Returns `true` if the key existed and has been removed, otherwise, `false`. */
  remove(key: K): boolean {
    this.assertUnlocked();

    const operations = this.#operations;
    const store = this.#store;

    if (!operations.has(store, key)) {
      return false;
    }

    this.#save(key, operations.get(store, key));
    operations.delete(store, key);
    this.#appended?.delete(key);

    return true;
  }

  /** Removes all keys, O(n). */
  removeAll(): void {
    this.assertUnlocked();

    const operations = this.#operations;
    const store = this.#store;

    operations.forEach(store, (value, key) => this.#save(key, value));
    operations.clear(store);
    this.#appended?.clear();
  }

  /** Saves all changes, O(changes). */
  checkpoint(): void {
    this.assertUnlocked();

    const appended = this.#appended;
    const operations = this.#operations;
    const order = this.#order;
    const original = this.#original;
    const store = this.#store;

    if (!original.size) {
      return;
    }

    if (order && appended) {
      for (const key of original.keys()) {
        operations.has(store, key) || order.delete(key);
      }

      // Inserted keys are enumerated last, in insertion order.
      for (const key of appended) {
        order.delete(key);
        order.add(key);
      }

      appended.clear();
    }

    original.clear();
  }

  /**
   * Discards all changes, O(changes).
   *
   * Checkpointed keys which were removed are restored to the end. If iteration order is kept, it is fixed lazily on
   * the next iteration, which is O(n) by itself.
   */
  restore(): void {
    this.assertUnlocked();

    const appended = this.#appended;
    const operations = this.#operations;
    const original = this.#original;
    const store = this.#store;

    if (!original.size) {
      return;
    }

    for (const [key, value] of original) {
      if (value === ABSENT) {
        operations.delete(store, key);
      } else {
        // Removed or re-inserted checkpointed keys are out of order.
        appended && (appended.has(key) || !operations.has(store, key)) && (this.#needsReorder = true);
        operations.set(store, key, value);
      }
    }

    appended?.clear();
    original.clear();
  }

  /** Fixes the iteration order of the store if needed, must be called before iterating the store, O(n). */
  reorder(): void {
    if (!this.#needsReorder) {
      return;
    }

    const appended = this.#appended;
    const operations = this.#operations;
    const order = this.#order;
    const store = this.#store;

    this.#needsReorder = false;

    if (!appended || !order) {
      return;
    }

    const move = (key: K): void => {
      const value = operations.get(store, key);

      operations.delete(store, key);
      operations.set(store, key, value);
    };

    // Re-inserting every key in the expected order: checkpointed keys which still exist, then inserted keys.
    for (const key of order) {
      operations.has(store, key) && !appended.has(key) && move(key);
    }

    for (const key of appended) {
      move(key);
    }
  }
}

export { Journal, type NativeOperations };
