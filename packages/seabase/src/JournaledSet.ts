/** Net changes made by userland to a `JournaledSet` during a recording session. */
type JournaledSetChanges<T> = {
  /** Values which were not in the set when recording started. */
  readonly added: ReadonlySet<T>;
  /** Values which were in the set when recording started. */
  readonly removed: ReadonlySet<T>;
};

/** Throws if the value is not valid for the set. */
type AssertValue = (value: unknown) => void;

/** Marks an added value in the journal. */
const ADDED = true;

/** Marks a deleted value in the journal. */
const DELETED = false;

const EMPTY_SET: ReadonlySet<never> = Object.freeze(new Set<never>());

const NO_CHANGES: JournaledSetChanges<never> = Object.freeze({ added: EMPTY_SET, removed: EMPTY_SET });

function acceptAnyValue(): void {}

/** Prevents userland from constructing the set via `set.constructor`. */
const CONSTRUCT_TOKEN = Symbol();

// Original methods are used to modify the internal slot, bypassing the overrides.
const { add: setAdd, clear: setClear, delete: setDelete, has: setHas } = Set.prototype;

type JournaledSetInternals = {
  /** Adds a value without validation and permission check, returns `true` if it was added. */
  add<T>(set: JournaledSet<T>, value: T): boolean;
  /** Saves changes made since the last checkpoint or restore. */
  checkpoint(set: JournaledSet<unknown>): void;
  /**
   * Creates a trusted set, initial values must be validated. Initial values are not considered as changes.
   *
   * @param assertValue Validates values added by userland, defaults to accept any values.
   */
  create<T>(values?: Iterable<NoInfer<T>> | undefined, assertValue?: AssertValue | undefined): JournaledSet<T>;
  /** Deletes a value without permission check, returns `true` if it was deleted. */
  delete<T>(set: JournaledSet<T>, value: T): boolean;
  /** Returns `true` if the value is a trusted set. */
  isJournaledSet(value: unknown): value is JournaledSet<unknown>;
  /**
   * Starts recording changes made by userland, userland can only modify the set while it is being recorded.
   *
   * Only 1 recording session at a time, otherwise, throw.
   *
   * @returns Function to stop recording and return net changes, can only be called once, otherwise, throw.
   */
  recordChanges<T>(set: JournaledSet<T>): () => JournaledSetChanges<T>;
  /** Discards changes made since the last checkpoint or restore, the order of re-added values is not preserved. */
  restore(set: JournaledSet<unknown>): void;
};

// Internal functions which can access private fields, populated by the static block of `JournaledSet`.
const internals = {} as JournaledSetInternals;

/**
 * Trusted `Set` with journaled changes, internal to the graph, e.g. "@type", "hasPart", "isPartOf", and "identifier" of a node.
 *
 * - Userland should treat it as a `Set`, values are stored in the native internal slot
 * - `add()` by userland validates the argument via the validator passed on creation
 * - Userland can only modify the set while changes are being recorded, e.g. inside an updater of the node owning the set
 * - Changes are journaled lazily (no allocation until the first change), checkpoint is O(1), restore is O(changes)
 * - Calling `Set.prototype.add/delete/clear` directly on the set bypasses change tracking and is not supported
 */
class JournaledSet<T> extends Set<T> {
  constructor(
    token: typeof CONSTRUCT_TOKEN,
    values?: Iterable<T> | undefined,
    assertValue: AssertValue = acceptAnyValue
  ) {
    // `Set` constructor calls `this.add()`, populate after super() to skip validation and journaling.
    super();

    if (token !== CONSTRUCT_TOKEN) {
      throw new TypeError('Illegal constructor');
    }

    this.#assertValue = assertValue;

    if (values) {
      for (const value of values) {
        setAdd.call(this, value);
      }
    }
  }

  #assertValue: AssertValue;
  /** Net changes since the last checkpoint or restore, `undefined` if there are none. */
  #journal: Map<T, typeof ADDED | typeof DELETED> | undefined;
  /** Token of the current recording session, `undefined` if not recording. */
  #recording: object | undefined;
  #recordedAdded: Set<T> | undefined;
  #recordedRemoved: Set<T> | undefined;

  static {
    internals.add = (set, value) => set.#add(value);
    internals.checkpoint = set => {
      set.#journal = undefined;
    };
    internals.create = <T>(values?: Iterable<T>, assertValue?: AssertValue) =>
      new JournaledSet<T>(CONSTRUCT_TOKEN, values, assertValue);
    internals.delete = (set, value) => set.#delete(value);
    internals.isJournaledSet = (value): value is JournaledSet<unknown> =>
      typeof value === 'object' && value !== null && #journal in value;
    internals.recordChanges = set => {
      if (set.#recording) {
        throw new Error('Changes of the set are already being recorded');
      }

      const recording = {};

      set.#recording = recording;

      return () => {
        if (set.#recording !== recording) {
          throw new Error('Recording of changes has already stopped');
        }

        const added = set.#recordedAdded;
        const removed = set.#recordedRemoved;

        set.#recording = set.#recordedAdded = set.#recordedRemoved = undefined;

        return added?.size || removed?.size ? { added: added ?? EMPTY_SET, removed: removed ?? EMPTY_SET } : NO_CHANGES;
      };
    };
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

  #assertWritable(): void {
    if (!this.#recording) {
      throw new Error('Set can only be modified while its changes are being recorded');
    }
  }

  #recordAdd(value: T): void {
    this.#recordedRemoved?.delete(value) || (this.#recordedAdded ??= new Set()).add(value);
  }

  #recordDelete(value: T): void {
    this.#recordedAdded?.delete(value) || (this.#recordedRemoved ??= new Set()).add(value);
  }

  override add(value: T): this {
    this.#assertWritable();
    this.#assertValue(value);

    this.#add(value) && this.#recordAdd(value);

    return this;
  }

  override clear(): void {
    this.#assertWritable();

    for (const value of this) {
      this.#recordDelete(value);

      const journal = (this.#journal ??= new Map());

      journal.get(value) === ADDED ? journal.delete(value) : journal.set(value, DELETED);
    }

    setClear.call(this);
  }

  override delete(value: T): boolean {
    this.#assertWritable();

    if (!this.#delete(value)) {
      return false;
    }

    this.#recordDelete(value);

    return true;
  }
}

// `delete` is a reserved word and cannot be used as a variable name, it is renamed on export.
const { add, checkpoint, create, delete: deleteValue, isJournaledSet, recordChanges, restore } = internals;

export {
  add,
  checkpoint,
  create,
  deleteValue as delete,
  isJournaledSet,
  recordChanges,
  restore,
  type JournaledSet,
  type JournaledSetChanges
};
