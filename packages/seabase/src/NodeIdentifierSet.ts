import { is } from 'valibot';
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier.ts';

/** Net changes made by userland to a `NodeIdentifierSet` during a recording session. */
type NodeIdentifierSetChanges = {
  /** Identifiers which were not in the set when recording started. */
  readonly added: ReadonlySet<NodeIdentifier>;
  /** Identifiers which were in the set when recording started. */
  readonly removed: ReadonlySet<NodeIdentifier>;
};

/** Marks an added identifier in the journal. */
const ADDED = true;

/** Marks a deleted identifier in the journal. */
const DELETED = false;

const EMPTY_SET: ReadonlySet<NodeIdentifier> = Object.freeze(new Set<NodeIdentifier>());

const NO_CHANGES: NodeIdentifierSetChanges = Object.freeze({ added: EMPTY_SET, removed: EMPTY_SET });

/** Prevents userland from constructing the set via `set.constructor`. */
const CONSTRUCT_TOKEN = Symbol();

// Original methods are used to modify the internal slot, bypassing the overrides.
const { add: setAdd, delete: setDelete, has: setHas } = Set.prototype;

type NodeIdentifierSetInternals = {
  /** Adds an identifier without validation and permission check, returns `true` if it was added. */
  addIdentifier(set: NodeIdentifierSet, identifier: NodeIdentifier): boolean;
  /** Saves changes made since the last checkpoint or restore. */
  checkpoint(set: NodeIdentifierSet): void;
  /**
   * Creates a trusted set, identifiers must be validated. Initial identifiers are not considered as changes.
   *
   * @param assertAddable Called with the identifier before userland adds it, throws to reject the identifier.
   */
  create(
    identifiers?: Iterable<NodeIdentifier> | undefined,
    assertAddable?: ((identifier: NodeIdentifier) => void) | undefined
  ): NodeIdentifierSet;
  /** Deletes an identifier without permission check, returns `true` if it was deleted. */
  deleteIdentifier(set: NodeIdentifierSet, identifier: NodeIdentifier): boolean;
  /** Returns `true` if the value is a trusted set. */
  isNodeIdentifierSet(value: unknown): value is NodeIdentifierSet;
  /**
   * Starts recording changes made by userland, userland can only modify the set while it is being recorded.
   *
   * Only 1 recording session at a time, otherwise, throw.
   *
   * @returns Function to stop recording and return net changes, can only be called once, otherwise, throw.
   */
  recordChanges(set: NodeIdentifierSet): () => NodeIdentifierSetChanges;
  /** Discards changes made since the last checkpoint or restore, the order of re-added identifiers is not preserved. */
  restore(set: NodeIdentifierSet): void;
  /** Throws if userland cannot add the value, i.e. validations of `add()` without modifying the set. */
  validate(set: NodeIdentifierSet, value: unknown): void;
};

// Graph-internal functions which can access private fields, populated by the static block of `NodeIdentifierSet`.
const internals = {} as NodeIdentifierSetInternals;

/**
 * Trusted `Set<NodeIdentifier>` for "hasPart" and "isPartOf", internal to the graph.
 *
 * - Userland should treat it as a `Set<NodeIdentifier>`, values are stored in the native internal slot
 * - All identifiers in the set are validated
 * - Userland can only modify the set inside an updater of the node owning the set, `add()` validates the argument
 * - Graph-internal `addIdentifier()` bypasses validation, including the `assertAddable` passed to `create()`
 * - Changes are journaled lazily (no allocation until the first change), checkpoint is O(1), restore is O(changes)
 * - Calling `Set.prototype.add/delete/clear` directly on the set bypasses change tracking and is not supported
 */
class NodeIdentifierSet extends Set<NodeIdentifier> {
  constructor(
    token: typeof CONSTRUCT_TOKEN,
    identifiers?: Iterable<NodeIdentifier> | undefined,
    assertAddable?: ((identifier: NodeIdentifier) => void) | undefined
  ) {
    // `Set` constructor calls `this.add()`, populate after super() to skip validation and journaling.
    super();

    if (token !== CONSTRUCT_TOKEN) {
      throw new TypeError('Illegal constructor');
    }

    this.#assertAddable = assertAddable;

    if (identifiers) {
      for (const identifier of identifiers) {
        setAdd.call(this, identifier);
      }
    }
  }

  #assertAddable: ((identifier: NodeIdentifier) => void) | undefined;
  /** Net changes since the last checkpoint or restore, `undefined` if there are none. */
  #journal: Map<NodeIdentifier, typeof ADDED | typeof DELETED> | undefined;
  /** Token of the current recording session, `undefined` if not recording. */
  #recording: object | undefined;
  #recordedAdded: Set<NodeIdentifier> | undefined;
  #recordedRemoved: Set<NodeIdentifier> | undefined;

  static {
    internals.addIdentifier = (set, identifier) => set.#add(identifier);
    internals.checkpoint = set => {
      set.#journal = undefined;
    };
    internals.create = (identifiers, assertAddable) =>
      new NodeIdentifierSet(CONSTRUCT_TOKEN, identifiers, assertAddable);
    internals.deleteIdentifier = (set, identifier) => set.#delete(identifier);
    internals.isNodeIdentifierSet = (value): value is NodeIdentifierSet =>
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

      for (const [identifier, change] of journal) {
        change === ADDED ? setDelete.call(set, identifier) : setAdd.call(set, identifier);
      }

      set.#journal = undefined;
    };
    internals.validate = (set, value) => set.#validate(value);
  }

  #add(identifier: NodeIdentifier): boolean {
    if (setHas.call(this, identifier)) {
      return false;
    }

    setAdd.call(this, identifier);
    this.#journalChange(identifier, ADDED);

    return true;
  }

  #delete(identifier: NodeIdentifier): boolean {
    if (!setDelete.call(this, identifier)) {
      return false;
    }

    this.#journalChange(identifier, DELETED);

    return true;
  }

  /** Journals the change, an opposite change journaled earlier is cancelled out instead. */
  #journalChange(identifier: NodeIdentifier, change: typeof ADDED | typeof DELETED): void {
    const journal = (this.#journal ??= new Map());

    journal.get(identifier) === (change === ADDED ? DELETED : ADDED)
      ? journal.delete(identifier)
      : journal.set(identifier, change);
  }

  #validate(value: unknown): asserts value is NodeIdentifier {
    if (!is(nodeIdentifierSchema, value)) {
      throw new TypeError('Value must be a node identifier');
    }

    this.#assertAddable?.(value);
  }

  #assertWritable(): void {
    if (!this.#recording) {
      throw new Error('Set can only be modified inside the updater of the node owning it');
    }
  }

  #recordAdd(identifier: NodeIdentifier): void {
    this.#recordedRemoved?.delete(identifier) || (this.#recordedAdded ??= new Set()).add(identifier);
  }

  #recordDelete(identifier: NodeIdentifier): void {
    this.#recordedAdded?.delete(identifier) || (this.#recordedRemoved ??= new Set()).add(identifier);
  }

  override add(value: NodeIdentifier): this {
    this.#assertWritable();
    this.#validate(value);

    this.#add(value) && this.#recordAdd(value);

    return this;
  }

  override clear(): void {
    this.#assertWritable();

    // Deleting the current element while iterating a Set is safe, remaining elements are still visited.
    for (const identifier of this) {
      // #delete will never return `false` because it's iterating all existing items.
      this.#delete(identifier);
      this.#recordDelete(identifier);
    }
  }

  override delete(value: NodeIdentifier): boolean {
    this.#assertWritable();

    if (!this.#delete(value)) {
      return false;
    }

    this.#recordDelete(value);

    return true;
  }
}

const { addIdentifier, checkpoint, create, deleteIdentifier, isNodeIdentifierSet, recordChanges, restore, validate } =
  internals;

export {
  addIdentifier,
  checkpoint,
  create,
  deleteIdentifier,
  isNodeIdentifierSet,
  recordChanges,
  restore,
  validate,
  type NodeIdentifierSet,
  type NodeIdentifierSetChanges
};
