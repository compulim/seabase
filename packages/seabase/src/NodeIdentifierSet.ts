import { is } from 'valibot';
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier.ts';

/** Net changes made by userland to a `NodeIdentifierSet` during a recording session. */
type NodeIdentifierSetChanges<T extends string = NodeIdentifier> = {
  /** Identifiers which were not in the set when recording started. */
  readonly added: ReadonlySet<T>;
  /** Identifiers which were in the set when recording started. */
  readonly removed: ReadonlySet<T>;
};

/** Throws if the value is not valid for the set. */
type AssertValue = (value: unknown) => void;

/** Marks an added identifier in the journal. */
const ADDED = true;

/** Marks a deleted identifier in the journal. */
const DELETED = false;

const EMPTY_SET: ReadonlySet<never> = Object.freeze(new Set<never>());

const NO_CHANGES: NodeIdentifierSetChanges<never> = Object.freeze({ added: EMPTY_SET, removed: EMPTY_SET });

function assertNodeIdentifier(value: unknown): void {
  if (!is(nodeIdentifierSchema, value)) {
    throw new TypeError('Value must be a node identifier');
  }
}

/** Prevents userland from constructing the set via `set.constructor`. */
const CONSTRUCT_TOKEN = Symbol();

// Original methods are used to modify the internal slot, bypassing the overrides.
const { add: setAdd, clear: setClear, delete: setDelete, has: setHas } = Set.prototype;

type NodeIdentifierSetInternals = {
  /** Adds an identifier without validation and permission check, returns `true` if it was added. */
  addIdentifier<T extends string>(set: NodeIdentifierSet<T>, identifier: T): boolean;
  /** Saves changes made since the last checkpoint or restore. */
  checkpoint(set: NodeIdentifierSet<string>): void;
  /**
   * Creates a trusted set, identifiers must be validated. Initial identifiers are not considered as changes.
   *
   * @param assertValue Validates values added by userland, defaults to node identifier. Set of other strings can be created by passing a different validator.
   */
  create<T extends string = NodeIdentifier>(
    identifiers?: Iterable<NoInfer<T>> | undefined,
    assertValue?: AssertValue | undefined
  ): NodeIdentifierSet<T>;
  /** Deletes an identifier without permission check, returns `true` if it was deleted. */
  deleteIdentifier<T extends string>(set: NodeIdentifierSet<T>, identifier: T): boolean;
  /** Returns `true` if the value is a trusted set. */
  isNodeIdentifierSet(value: unknown): value is NodeIdentifierSet<string>;
  /**
   * Starts recording changes made by userland, userland can only modify the set while it is being recorded.
   *
   * Only 1 recording session at a time, otherwise, throw.
   *
   * @returns Function to stop recording and return net changes, can only be called once, otherwise, throw.
   */
  recordChanges<T extends string>(set: NodeIdentifierSet<T>): () => NodeIdentifierSetChanges<T>;
  /** Discards changes made since the last checkpoint or restore, the order of re-added identifiers is not preserved. */
  restore(set: NodeIdentifierSet<string>): void;
};

// Graph-internal functions which can access private fields, populated by the static block of `NodeIdentifierSet`.
const internals = {} as NodeIdentifierSetInternals;

/**
 * Trusted `Set<NodeIdentifier>` for "hasPart", "isPartOf", and "identifier" of a node, internal to the graph.
 *
 * - Userland should treat it as a `Set<NodeIdentifier>`, values are stored in the native internal slot
 * - All identifiers in the set are validated, a different validator can be used for sets of other strings (e.g. "@type")
 * - Userland can only modify the set inside an updater of the node owning the set, `add()` validates the argument
 * - Changes are journaled lazily (no allocation until the first change), checkpoint is O(1), restore is O(changes)
 * - Calling `Set.prototype.add/delete/clear` directly on the set bypasses change tracking and is not supported
 */
class NodeIdentifierSet<T extends string = NodeIdentifier> extends Set<T> {
  constructor(
    token: typeof CONSTRUCT_TOKEN,
    identifiers?: Iterable<T> | undefined,
    assertValue: AssertValue = assertNodeIdentifier
  ) {
    // `Set` constructor calls `this.add()`, populate after super() to skip validation and journaling.
    super();

    if (token !== CONSTRUCT_TOKEN) {
      throw new TypeError('Illegal constructor');
    }

    this.#assertValue = assertValue;

    if (identifiers) {
      for (const identifier of identifiers) {
        setAdd.call(this, identifier);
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
    internals.addIdentifier = (set, identifier) => set.#add(identifier);
    internals.checkpoint = set => {
      set.#journal = undefined;
    };
    internals.create = <T extends string>(identifiers?: Iterable<T>, assertValue?: AssertValue) =>
      new NodeIdentifierSet<T>(CONSTRUCT_TOKEN, identifiers, assertValue);
    internals.deleteIdentifier = (set, identifier) => set.#delete(identifier);
    internals.isNodeIdentifierSet = (value): value is NodeIdentifierSet<string> =>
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

        return added?.size || removed?.size
          ? { added: added ?? EMPTY_SET, removed: removed ?? EMPTY_SET }
          : NO_CHANGES;
      };
    };
    internals.restore = set => {
      const journal = set.#journal;

      if (!journal) {
        return;
      }

      for (const [identifier, change] of journal) {
        change === ADDED ? setDelete.call(set, identifier) : setAdd.call(set, identifier);
      }

      set.#journal = undefined;
    };
  }

  #add(identifier: T): boolean {
    if (setHas.call(this, identifier)) {
      return false;
    }

    setAdd.call(this, identifier);

    const journal = (this.#journal ??= new Map());

    journal.get(identifier) === DELETED ? journal.delete(identifier) : journal.set(identifier, ADDED);

    return true;
  }

  #delete(identifier: T): boolean {
    if (!setDelete.call(this, identifier)) {
      return false;
    }

    const journal = (this.#journal ??= new Map());

    journal.get(identifier) === ADDED ? journal.delete(identifier) : journal.set(identifier, DELETED);

    return true;
  }

  #assertWritable(): void {
    if (!this.#recording) {
      throw new Error('Set can only be modified inside the updater of the node owning it');
    }
  }

  #recordAdd(identifier: T): void {
    this.#recordedRemoved?.delete(identifier) || (this.#recordedAdded ??= new Set()).add(identifier);
  }

  #recordDelete(identifier: T): void {
    this.#recordedAdded?.delete(identifier) || (this.#recordedRemoved ??= new Set()).add(identifier);
  }

  override add(value: T): this {
    this.#assertWritable();
    this.#assertValue(value);

    this.#add(value) && this.#recordAdd(value);

    return this;
  }

  override clear(): void {
    this.#assertWritable();

    for (const identifier of this) {
      this.#recordDelete(identifier);

      const journal = (this.#journal ??= new Map());

      journal.get(identifier) === ADDED ? journal.delete(identifier) : journal.set(identifier, DELETED);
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

const { addIdentifier, checkpoint, create, deleteIdentifier, isNodeIdentifierSet, recordChanges, restore } = internals;

export {
  addIdentifier,
  checkpoint,
  create,
  deleteIdentifier,
  isNodeIdentifierSet,
  recordChanges,
  restore,
  type NodeIdentifierSet,
  type NodeIdentifierSetChanges
};
