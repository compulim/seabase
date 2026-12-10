/**
 * Hooks called when userland modifies the set, they are not called by internal functions (e.g. `add()` or `restore()`).
 *
 * Every hook receives the set, so the same hooks could be shared by multiple sets.
 */
type JournaledSetHooks<T> = {
  /** Validates the value added by userland, throws if it is invalid. Called after `beforeWrite()`. */
  assertValue?: ((value: unknown) => void) | undefined;
  /** Called before every write by userland, throws if the set is not writable. */
  beforeWrite?: ((set: JournaledSet<T>) => void) | undefined;
  /** Called after a value is added by userland. */
  onAdd?: ((set: JournaledSet<T>, value: T) => void) | undefined;
  /** Called after a value is deleted by userland, including `clear()`. */
  onDelete?: ((set: JournaledSet<T>, value: T) => void) | undefined;
};

/** Marks an added value in the journal. */
const ADDED = true;

/** Marks a deleted value in the journal. */
const DELETED = false;

const NO_HOOKS = Object.freeze({});

/** Prevents userland from constructing the set via `set.constructor`. */
const CONSTRUCT_TOKEN = Symbol();

// Original methods are used to modify the internal slot, bypassing the overrides.
const { add: setAdd, clear: setClear, delete: setDelete, has: setHas } = Set.prototype;

type JournaledSetInternals = {
  /** Adds a value without validation and hooks, returns `true` if it was added. */
  add<T>(set: JournaledSet<T>, value: T): boolean;
  /** Saves changes made since the last checkpoint or restore. */
  checkpoint<T>(set: JournaledSet<T>): void;
  /**
   * Creates a trusted set, initial values must be validated. Initial values are not considered as changes.
   *
   * @param hooks Called when userland modifies the set, defaults to accept any values and writes.
   */
  create<T>(
    values?: Iterable<NoInfer<T>> | undefined,
    hooks?: JournaledSetHooks<NoInfer<T>> | undefined
  ): JournaledSet<T>;
  /** Deletes a value without hooks, returns `true` if it was deleted. */
  delete<T>(set: JournaledSet<T>, value: T): boolean;
  /** Returns `true` if the value is a trusted set. */
  isJournaledSet(value: unknown): value is JournaledSet<unknown>;
  /** Discards changes made since the last checkpoint or restore, the order of re-added values is not preserved. */
  restore<T>(set: JournaledSet<T>): void;
};

// Internal functions which can access private fields, populated by the static block of `JournaledSet`.
const internals = {} as JournaledSetInternals;

/**
 * Trusted `Set` with journaled changes, internal to the graph, e.g. "@type", "hasPart", "isPartOf", and "identifier" of a node.
 *
 * - Userland should treat it as a `Set`, values are stored in the native internal slot
 * - Writes by userland call the hooks passed on creation, e.g. to validate the value, or to reject when not writable
 * - Changes are journaled lazily (no allocation until the first change), checkpoint is O(1), restore is O(changes)
 * - Calling `Set.prototype.add/delete/clear` directly on the set bypasses change tracking and is not supported
 */
class JournaledSet<T> extends Set<T> {
  constructor(token: typeof CONSTRUCT_TOKEN, values?: Iterable<T> | undefined, hooks: JournaledSetHooks<T> = NO_HOOKS) {
    // `Set` constructor calls `this.add()`, populate after super() to skip validation and journaling.
    super();

    if (token !== CONSTRUCT_TOKEN) {
      throw new TypeError('Illegal constructor');
    }

    this.#hooks = hooks;

    if (values) {
      for (const value of values) {
        setAdd.call(this, value);
      }
    }
  }

  #hooks: JournaledSetHooks<T>;

  /** Net changes since the last checkpoint or restore, `undefined` if there are none. */
  #journal: Map<T, typeof ADDED | typeof DELETED> | undefined;

  static {
    internals.add = (set, value) => set.#add(value);
    internals.checkpoint = set => {
      set.#journal = undefined;
    };
    internals.create = <T>(values?: Iterable<T>, hooks?: JournaledSetHooks<T>) =>
      new JournaledSet<T>(CONSTRUCT_TOKEN, values, hooks);
    internals.delete = (set, value) => set.#delete(value);
    internals.isJournaledSet = (value): value is JournaledSet<unknown> =>
      typeof value === 'object' && value !== null && #journal in value;
    internals.restore = set => {
      const journal = set.#journal;

      if (!journal) {
        return;
      }

      for (const [value, change] of journal) {
        change === ADDED ? setDelete.call(set, value) : setAdd.call(set, value);
      }

      set.#journal = undefined;
    };
  }

  #add(value: T): boolean {
    if (setHas.call(this, value)) {
      return false;
    }

    setAdd.call(this, value);

    const journal = (this.#journal ??= new Map());

    journal.get(value) === DELETED ? journal.delete(value) : journal.set(value, ADDED);

    return true;
  }

  #delete(value: T): boolean {
    if (!setDelete.call(this, value)) {
      return false;
    }

    const journal = (this.#journal ??= new Map());

    journal.get(value) === ADDED ? journal.delete(value) : journal.set(value, DELETED);

    return true;
  }

  override add(value: T): this {
    const hooks = this.#hooks;

    hooks.beforeWrite?.(this);
    hooks.assertValue?.(value);

    this.#add(value) && hooks.onAdd?.(this, value);

    return this;
  }

  override clear(): void {
    const hooks = this.#hooks;

    hooks.beforeWrite?.(this);

    // Deleting the value being visited is safe while iterating a `Set`.
    for (const value of this) {
      this.#delete(value);
      hooks.onDelete?.(this, value);
    }

    setClear.call(this);
  }

  override delete(value: T): boolean {
    const hooks = this.#hooks;

    hooks.beforeWrite?.(this);

    if (!this.#delete(value)) {
      return false;
    }

    hooks.onDelete?.(this, value);

    return true;
  }
}

// `delete` is a reserved word and cannot be used as a variable name, it is renamed on export.
const { add, checkpoint, create, delete: deleteValue, isJournaledSet, restore } = internals;

export {
  add,
  checkpoint,
  create,
  deleteValue as delete,
  isJournaledSet,
  restore,
  type JournaledSet,
  type JournaledSetHooks
};
