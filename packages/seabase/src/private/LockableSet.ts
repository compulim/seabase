/** Prevents userland from constructing the set via `set.constructor`. */
const CONSTRUCT_TOKEN = Symbol();

// Original methods are used to modify the internal slot, bypassing the overrides.
const { add: setAdd, clear: setClear, delete: setDelete, has: setHas, values: setValues } = Set.prototype;

type LockableSetInit<T> = {
  /** Throws if the set is not writable, called before every modification. */
  readonly assertWritable: () => void;
  /** Throws if the value is invalid, otherwise, returns the value to add. */
  readonly validate: (value: unknown) => T;
};

type LockableSetInternals = {
  /** Saves changes made since the last checkpoint or restore, returns `true` if there were changes. */
  checkpoint(set: LockableSet<unknown>): boolean;
  /** Creates a set, initial values must be validated. Initial values are not considered as changes. */
  create<T>(init: LockableSetInit<T>, values?: Iterable<T> | undefined): LockableSet<T>;
  /** Discards changes made since the last checkpoint or restore, returns `true` if there were changes. */
  restore(set: LockableSet<unknown>): boolean;
};

// Internal functions which can access private fields, populated by the static block of `LockableSet`.
const internals = {} as LockableSetInternals;

/**
 * `Set` which can only be modified while it is writable, and can be checkpointed/restored.
 *
 * - Userland should treat it as a `Set<T>`, values are stored in the native internal slot
 * - All values are validated before they are added
 * - Values are saved on the first modification since the last checkpoint, restore preserves the order of values,
 *   designed for sets with few values (e.g. "@type" and "identifier")
 * - Calling `Set.prototype.add/delete/clear` directly on the set bypasses the checks and is not supported
 */
class LockableSet<T> extends Set<T> {
  constructor(token: typeof CONSTRUCT_TOKEN, init: LockableSetInit<T>, values?: Iterable<T> | undefined) {
    // `Set` constructor calls `this.add()`, populate after super() to skip validation.
    super();

    if (token !== CONSTRUCT_TOKEN) {
      throw new TypeError('Illegal constructor');
    }

    this.#assertWritable = init.assertWritable;
    this.#validate = init.validate;

    if (values) {
      for (const value of values) {
        setAdd.call(this, value);
      }
    }
  }

  #assertWritable: () => void;
  /** Values at the last checkpoint, `undefined` if not modified since then. */
  #saved: T[] | undefined;
  #validate: (value: unknown) => T;

  static {
    internals.checkpoint = set => {
      const changed = !!set.#saved;

      set.#saved = undefined;

      return changed;
    };
    internals.create = (init, values) => new LockableSet(CONSTRUCT_TOKEN, init, values);
    internals.restore = set => {
      const saved = set.#saved;

      if (!saved) {
        return false;
      }

      setClear.call(set);

      for (const value of saved) {
        setAdd.call(set, value);
      }

      set.#saved = undefined;

      return true;
    };
  }

  #save(): void {
    this.#saved ??= Array.from(setValues.call(this) as SetIterator<T>);
  }

  override add(value: T): this {
    this.#assertWritable();

    value = this.#validate(value);

    if (!setHas.call(this, value)) {
      this.#save();
      setAdd.call(this, value);
    }

    return this;
  }

  override clear(): void {
    this.#assertWritable();

    if (this.size) {
      this.#save();
      setClear.call(this);
    }
  }

  override delete(value: T): boolean {
    this.#assertWritable();

    if (!setHas.call(this, value)) {
      return false;
    }

    this.#save();

    return setDelete.call(this, value);
  }
}

const { checkpoint, create, restore } = internals;

export { checkpoint, create, restore, type LockableSet, type LockableSetInit };
