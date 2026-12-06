import { createUndoableSet, Symbol as UndoableSymbol, type UndoableSet } from '@compulim/undoability';
import { parse } from 'valibot';
import { type NodeIdentifier } from './schema/NodeIdentifier.ts';
import { nodeReferenceSchema, type NodeReference } from './schema/NodeReference.ts';

/** Net changes made by userland to a relationship set during a recording session. */
type PartSetChanges = {
  /** Identifiers that were not in the set before recording started. */
  readonly added: Set<NodeIdentifier>;
  /** Identifiers that were in the set before recording started. */
  readonly deleted: Set<NodeIdentifier>;
};

type SetMethodName =
  'difference' | 'intersection' | 'isDisjointFrom' | 'isSubsetOf' | 'isSupersetOf' | 'symmetricDifference' | 'union';

const SET_METHOD_NAMES: readonly SetMethodName[] = Object.freeze([
  'difference',
  'intersection',
  'isDisjointFrom',
  'isSubsetOf',
  'isSupersetOf',
  'symmetricDifference',
  'union'
]);

function toNodeReference(identifier: NodeIdentifier): NodeReference {
  return { '@id': identifier };
}

function toEntry(identifier: NodeIdentifier): [NodeReference, NodeReference] {
  const reference = toNodeReference(identifier);

  return [reference, reference];
}

function getIdentifier(value: unknown): unknown {
  return typeof value === 'object' && value !== null ? (value as { '@id'?: unknown })['@id'] : undefined;
}

type PartSetInternals = {
  addIdentifier: (set: PartSet, identifier: NodeIdentifier) => boolean;
  deleteIdentifier: (set: PartSet, identifier: NodeIdentifier) => boolean;
  hasIdentifier: (set: PartSet, identifier: NodeIdentifier) => boolean;
  identifiersOf: (set: PartSet) => ReadonlySet<NodeIdentifier>;
  /**
   * Starts recording changes made via `add()`/`delete()`/`clear()`, throws if the set is already recording.
   *
   * @returns Function to stop recording and return the net changes, it must be called exactly once, even on failure
   */
  recordChanges: (set: PartSet) => () => PartSetChanges;
};

// Graph-internal functions which can access private fields, populated by the static block of `PartSet`.
// They are not exposed to userland via the set.
const internals = {} as PartSetInternals;

/**
 * Relationship set of "hasPart" and "isPartOf".
 *
 * - Values are stored as identifiers in an undoable set, comparisons are done by "@id" (string) instead of by identity
 * - Reading (iterating) projects identifiers into new node references (`{ "@id": string }`) on-the-fly
 * - `add()` throws immediately if the value is not a node reference
 *
 * Caveats:
 *
 * - Values are not stored in the native internal slots, calling `Set.prototype.*` directly on this set is not supported
 * - Node references read from the set are new objects on every read, they should be compared by "@id"
 */
class PartSet extends Set<NodeReference> {
  constructor(identifiers?: Iterable<NodeIdentifier> | undefined) {
    // Values are not stored in the native internal slots, they are stored in the undoable set.
    super();

    this.#identifiers = createUndoableSet(identifiers);
  }

  #changes: PartSetChanges | undefined;
  #identifiers: UndoableSet<NodeIdentifier>;

  static {
    internals.addIdentifier = (set, identifier) => {
      if (set.#identifiers.has(identifier)) {
        return false;
      }

      set.#identifiers.add(identifier);

      return true;
    };

    internals.deleteIdentifier = (set, identifier) => set.#identifiers.delete(identifier);
    internals.hasIdentifier = (set, identifier) => set.#identifiers.has(identifier);
    internals.identifiersOf = set => set.#identifiers;
    internals.recordChanges = set => {
      if (set.#changes) {
        throw new Error('Changes of the set are already being recorded');
      }

      const changes: PartSetChanges = { added: new Set(), deleted: new Set() };

      set.#changes = changes;

      return () => {
        if (set.#changes !== changes) {
          throw new Error('Recording of changes has already stopped');
        }

        set.#changes = undefined;

        return changes;
      };
    };
  }

  #logAdd(identifier: NodeIdentifier): void {
    const changes = this.#changes;

    changes && (changes.deleted.delete(identifier) || changes.added.add(identifier));
  }

  #logDelete(identifier: NodeIdentifier): void {
    const changes = this.#changes;

    changes && (changes.added.delete(identifier) || changes.deleted.add(identifier));
  }

  override get size(): number {
    return this.#identifiers.size;
  }

  override add(value: NodeReference): this {
    const identifier = parse(nodeReferenceSchema, value)['@id'];

    if (!this.#identifiers.has(identifier)) {
      this.#identifiers.add(identifier);
      this.#logAdd(identifier);
    }

    return this;
  }

  override clear(): void {
    if (this.#changes) {
      for (const identifier of this.#identifiers) {
        this.#logDelete(identifier);
      }
    }

    this.#identifiers.clear();
  }

  override delete(value: NodeReference): boolean {
    const identifier = getIdentifier(value) as NodeIdentifier;

    if (!this.#identifiers.delete(identifier)) {
      return false;
    }

    this.#logDelete(identifier);

    return true;
  }

  override entries(): SetIterator<[NodeReference, NodeReference]> {
    return this.#identifiers.values().map(toEntry) as unknown as SetIterator<[NodeReference, NodeReference]>;
  }

  override forEach(
    callbackfn: (value: NodeReference, value2: NodeReference, set: Set<NodeReference>) => void,
    thisArg?: unknown
  ): void {
    for (const identifier of this.#identifiers) {
      const reference = toNodeReference(identifier);

      callbackfn.call(thisArg, reference, reference, this);
    }
  }

  override has(value: NodeReference): boolean {
    return this.#identifiers.has(getIdentifier(value) as NodeIdentifier);
  }

  override keys(): SetIterator<NodeReference> {
    return this.values();
  }

  override values(): SetIterator<NodeReference> {
    return this.#identifiers.values().map(toNodeReference) as unknown as SetIterator<NodeReference>;
  }

  override [Symbol.iterator](): SetIterator<NodeReference> {
    return this.values();
  }

  [UndoableSymbol.checkpoint](): boolean {
    return this.#identifiers[UndoableSymbol.checkpoint]();
  }

  [UndoableSymbol.restore](): boolean {
    return this.#identifiers[UndoableSymbol.restore]();
  }
}

const { addIdentifier, deleteIdentifier, hasIdentifier, identifiersOf, recordChanges } = internals;

// Native set methods (e.g. `difference`) read values from the native internal slots of `this`, which is empty.
// Run them against identifiers instead, so values are compared by "@id" rather than by identity.
// `other` is any set-like, values from `union()`/`symmetricDifference()` must be node references.
for (const name of SET_METHOD_NAMES) {
  const method = (
    Set.prototype as unknown as Record<SetMethodName, (this: Set<unknown>, other: ReadonlySetLike<unknown>) => unknown>
  )[name];

  method &&
    Object.defineProperty(PartSet.prototype, name, {
      configurable: true,
      value: function (this: PartSet, other: ReadonlySetLike<unknown>) {
        const isAdding = name === 'union' || name === 'symmetricDifference';
        const otherIdentifiers =
          other instanceof PartSet
            ? identifiersOf(other)
            : new Set(
                Iterator.from(other.keys()).map(value =>
                  isAdding ? parse(nodeReferenceSchema, value)['@id'] : getIdentifier(value)
                )
              );
        const result = method.call(new Set(identifiersOf(this)), otherIdentifiers);

        return result instanceof Set ? new PartSet(result as Set<NodeIdentifier>) : result;
      },
      writable: true
    });
}

export { addIdentifier, deleteIdentifier, hasIdentifier, identifiersOf, PartSet, recordChanges, type PartSetChanges };
