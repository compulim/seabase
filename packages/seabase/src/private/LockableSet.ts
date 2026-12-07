import { UndoableSet } from '@compulim/undoability';

/** Prevents userland from constructing the set via `set.constructor`. */
const CONSTRUCT_TOKEN = Symbol();

type LockableSetInit<T> = {
  /** Throws if the set is not writable, called before every modification. */
  readonly assertWritable: () => void;
  /** Throws if the value is invalid, otherwise, returns the value to add. */
  readonly validate: (value: unknown) => T;
};

/**
 * Undoable `Set` which can only be modified while it is writable, all values are validated before they are added.
 *
 * - Userland should treat it as a `Set<T>`, values are stored in the native internal slot
 * - Use `[Symbol.checkpoint]()` or `[Symbol.restore]()` of `@compulim/undoability` to save or discard changes
 * - Calling `Set.prototype.add/delete/clear` (or `UndoableSet.prototype`) directly on the set bypasses the checks and is
 *   not supported
 * - `[Symbol.checkpoint]()` and `[Symbol.restore]()` are for the owner (i.e. graph) only, userland calling them is not
 *   supported
 */
class LockableSet<T> extends UndoableSet<T> {
  /** Initial values must be validated, they are not considered as changes. */
  constructor(token: typeof CONSTRUCT_TOKEN, init: LockableSetInit<T>, values?: Iterable<T> | undefined) {
    if (token !== CONSTRUCT_TOKEN) {
      throw new TypeError('Illegal constructor');
    }

    // `UndoableSet` does not call `this.add()` for initial values.
    super(values);

    this.#assertWritable = init.assertWritable;
    this.#validate = init.validate;

    Object.preventExtensions(this);
  }

  #assertWritable: () => void;
  #validate: (value: unknown) => T;

  static {
    Object.freeze(this.prototype);
  }

  override add(value: T): this {
    this.#assertWritable();

    return super.add(this.#validate(value));
  }

  override clear(): void {
    this.#assertWritable();
    super.clear();
  }

  override delete(value: T): boolean {
    this.#assertWritable();

    return super.delete(value);
  }
}

/** Creates a set, initial values must be validated. Initial values are not considered as changes. */
function createLockableSet<T>(init: LockableSetInit<T>, values?: Iterable<T> | undefined): LockableSet<T> {
  return new LockableSet(CONSTRUCT_TOKEN, init, values);
}

export { createLockableSet, type LockableSet, type LockableSetInit };
