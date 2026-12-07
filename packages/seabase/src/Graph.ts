import { createUndoable, createUndoableMap, Symbol as UndoableSymbol, type Undoable } from '@compulim/undoability';
import { boolean, literal, object, optional, parse, set, type InferOutput } from 'valibot';
import {
  addIdentifier,
  checkpoint as checkpointNodeIdentifierSet,
  create as createNodeIdentifierSet,
  deleteIdentifier,
  recordChanges,
  restore as restoreNodeIdentifierSet,
  type NodeIdentifierSet,
  type NodeIdentifierSetChanges
} from './NodeIdentifierSet.ts';
import { EMPTY_ITERATOR, EMPTY_SET } from './noOp.ts';
import { nodeSchema, type Node } from './schema/Node.ts';
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier.ts';
import allIdenitifers from './schema/private/allIdentifiers.ts';

type GraphTransaction = {
  delete(identifier: NodeIdentifier): boolean;
  upsert(identifier: NodeIdentifier, updater: (node: Node | undefined) => Node): void;
};

type GraphController = {
  edit(transactor: (transaction: GraphTransaction) => void): Set<NodeIdentifier>;
};

type GraphUnderlyingSource = {
  start(controller: GraphController): void;
};

type GraphEntry = {
  readonly node: Undoable<Node>;
  // Pre-sorted child IDs. Do insertion sort when a new child is being owned and sort by its "temporal" property.
  // TODO: Consider using a jump list for quick searching. If jump list is desirable, then build an OM for that.
  sortedPartIds?: readonly NodeIdentifier[] | undefined;
};

type PartKey = 'hasPart' | 'isPartOf';

type TransactionState = {
  readonly affectedNodeIdentifiers: Set<NodeIdentifier>;
  /** Nodes modified during this transaction, they will be checkpointed on success or restored on failure. */
  readonly nodesToCheckpoint: Set<Undoable<Node>>;
  /** Part sets modified during this transaction, they will be checkpointed on success or restored on failure. */
  readonly partSetsToCheckpoint: Set<NodeIdentifierSet>;
  /**
   * Content of nested containers (e.g. "@type", "identifier", custom property arrays) of existing nodes passed to updater.
   *
   * Undoable node is shallow, updater may modify nested containers in-place, they are restored on failure. Lazily created.
   */
  snapshots: Map<NestedContainer, readonly unknown[] | number> | undefined;
};

/** Mutable values which could be nested in a node, excluding part sets which are journaled by themselves. */
type NestedContainer = Date | Set<unknown> | unknown[];

const PART_KEYS = Object.freeze(['hasPart', 'isPartOf'] as const);

const INVERSE_PART_KEY = Object.freeze({ [PART_KEYS[0]]: PART_KEYS[1], [PART_KEYS[1]]: PART_KEYS[0] } as const);

const NO_CHANGES: NodeIdentifierSetChanges = Object.freeze({ added: EMPTY_SET, removed: EMPTY_SET });

const nodeIdentifierPlainSetSchema = set(nodeIdentifierSchema);

type GraphChangeEventInit = {
  readonly affectedNodeIdentifiers: ReadonlySet<NodeIdentifier>;
};

class GraphChangeEvent extends Event {
  constructor(_type: 'change', eventInitDict: GraphChangeEventInit) {
    super('change');

    this.#affectedNodeIdentifiers = eventInitDict.affectedNodeIdentifiers;
  }

  #affectedNodeIdentifiers: ReadonlySet<NodeIdentifier>;

  get affectedNodeIdentifiers(): ReadonlySet<NodeIdentifier> {
    return this.#affectedNodeIdentifiers;
  }
}

const EMPTY_MAP: ReadonlyMap<NestedContainer, readonly unknown[] | number> = Object.freeze(new Map());

/** Snapshots nested containers of the node which are not snapshotted yet in this transaction, O(size of containers). */
function snapshotContainers(state: TransactionState, node: Node): void {
  for (const key in node) {
    if (key === PART_KEYS[0] || key === PART_KEYS[1]) {
      continue;
    }

    const value: unknown = node[key];

    if (value instanceof Date || value instanceof Set || Array.isArray(value)) {
      const snapshots = (state.snapshots ??= new Map());

      snapshots.has(value) ||
        snapshots.set(value, value instanceof Date ? value.getTime() : Array.from(value as Iterable<unknown>));
    }
  }
}

/** Restores content of the nested container from its snapshot. */
function restoreContainer(container: NestedContainer, snapshot: readonly unknown[] | number): void {
  if (container instanceof Date) {
    container.setTime(snapshot as number);
  } else if (container instanceof Set) {
    container.clear();

    for (const value of snapshot as readonly unknown[]) {
      container.add(value);
    }
  } else {
    const values = snapshot as readonly unknown[];

    container.length = values.length;

    for (let index = 0; index < values.length; index++) {
      container[index] = values[index];
    }
  }
}

class Graph extends EventTarget {
  constructor(graphSource: GraphUnderlyingSource) {
    super();

    graphSource.start({
      edit: transactor => {
        if (this.#editing) {
          throw new Error('edit() cannot be called inside another edit()');
        }

        const state: TransactionState = {
          affectedNodeIdentifiers: new Set(),
          nodesToCheckpoint: new Set(),
          partSetsToCheckpoint: new Set(),
          snapshots: undefined
        };

        // A failed upsert()/delete() may have partially modified the graph, the transaction must not be committed.
        let failure: { error: unknown } | undefined;
        let updating = false;

        const assertCallable = (): void => {
          if (updating) {
            const error = new Error('upsert() and delete() cannot be called inside an updater');

            // Updater may catch the error, the transaction must not be committed.
            failure ??= { error };

            throw error;
          } else if (failure) {
            // Fail-fast: the transaction is going to be rolled back, further operations are meaningless.
            throw new Error('upsert() and delete() cannot be called after a failed upsert() or delete()', {
              cause: failure.error
            });
          }
        };

        this.#editing = true;

        try {
          transactor({
            delete: identifier => {
              assertCallable();

              try {
                return this.#delete(state, identifier);
              } catch (error) {
                // We need to catch here to let the post-transactor code know it need to rollback.
                failure ??= { error };

                throw error;
              }
            },
            upsert: (identifier, updater) => {
              assertCallable();

              try {
                this.#upsert(state, identifier, node => {
                  updating = true;

                  try {
                    return updater(node);
                  } finally {
                    updating = false;
                  }
                });
              } catch (error) {
                // We need to catch here to let the post-transactor code know it need to rollback.
                failure ??= { error };

                throw error;
              }
            }
          });

          if (failure) {
            // Rethrow error during delete()/upsert() so we can rollback.
            throw new Error('Transaction cannot be committed after a failed upsert() or delete()', {
              cause: failure.error
            });
          }
        } catch (error) {
          for (const node of state.nodesToCheckpoint) {
            node[UndoableSymbol.restore]();
          }

          for (const partSet of state.partSetsToCheckpoint) {
            restoreNodeIdentifierSet(partSet);
          }

          for (const [container, snapshot] of state.snapshots ?? EMPTY_MAP) {
            restoreContainer(container, snapshot);
          }

          this.#identifierAliasMap[UndoableSymbol.restore]();
          this.#state[UndoableSymbol.restore]();

          throw error;
        } finally {
          this.#editing = false;
        }

        // Nothing failed, checkpoint all affected nodes and data structure.
        for (const node of state.nodesToCheckpoint) {
          node[UndoableSymbol.checkpoint]();
        }

        for (const partSet of state.partSetsToCheckpoint) {
          checkpointNodeIdentifierSet(partSet);
        }

        this.#identifierAliasMap[UndoableSymbol.checkpoint]();
        this.#state[UndoableSymbol.checkpoint]();

        const { affectedNodeIdentifiers } = state;

        // Affected node identifiers include identifiers that are being obsoleted in the latest checkpoint, we cannot simply derive it from `nodesToCheckpoint`.
        this.dispatchEvent(new GraphChangeEvent('change', { affectedNodeIdentifiers }));

        return Object.freeze(affectedNodeIdentifiers);
      }
    });
  }

  #editing = false;

  #delete(state: TransactionState, identifier: NodeIdentifier): boolean {
    identifier = parse(nodeIdentifierSchema, identifier);

    const entry = this.#queryEntryByIdentifier(identifier);

    if (!entry) {
      return false;
    }

    const { node } = entry;
    const atId = node['@id'];

    state.affectedNodeIdentifiers.add(atId);

    if (node.identifier) {
      for (const alias of node.identifier) {
        state.affectedNodeIdentifiers.add(alias);
        this.#identifierAliasMap.delete(alias);
      }
    }

    // Auto-inverse: parents no longer have this node as a child, and children no longer have this node as a parent.
    // The deleted node itself is not modified, it is restored with the state on rollback.
    for (const partKey of PART_KEYS) {
      const partIds = node[partKey];

      if (partIds) {
        for (const partId of partIds) {
          this.#unlinkPart(state, atId, partKey, partId);
        }
      }
    }

    this.#state.delete(atId);

    return true;
  }

  #upsert(state: TransactionState, identifier: NodeIdentifier, updater: (node: Node | undefined) => Node): void {
    identifier = parse(nodeIdentifierSchema, identifier);

    const { affectedNodeIdentifiers, nodesToCheckpoint, partSetsToCheckpoint } = state;
    const entry = this.#queryEntryByIdentifier(identifier);

    // Updater may modify the existing undoable node in-place, it must be restored if anything failed.
    entry && nodesToCheckpoint.add(entry.node);

    // Updater may modify nested containers of the existing node in-place, snapshot them for rollback.
    entry && snapshotContainers(state, entry.node);

    // Snapshot before calling updater, as updater may modify the existing node in-place.
    const prevAtId = entry?.node['@id'];
    const prevAliases: readonly NodeIdentifier[] = Array.from(entry?.node.identifier ?? []);
    const prevHasPart = entry?.node.hasPart as NodeIdentifierSet | undefined;
    const prevIsPartOf = entry?.node.isPartOf as NodeIdentifierSet | undefined;

    // Userland can only modify part sets of this node while they are being recorded, i.e. inside the updater.
    // Changes made by userland are journaled in the set, it must be restored if anything failed.
    prevHasPart && partSetsToCheckpoint.add(prevHasPart);
    prevIsPartOf && partSetsToCheckpoint.add(prevIsPartOf);

    const stopRecordingHasPart = prevHasPart && recordChanges(prevHasPart);
    const stopRecordingIsPartOf = prevIsPartOf && recordChanges(prevIsPartOf);
    let recordedHasPartChanges: NodeIdentifierSetChanges | undefined;
    let recordedIsPartOfChanges: NodeIdentifierSetChanges | undefined;
    let node: Node;

    try {
      node = updater(entry?.node);
    } finally {
      recordedHasPartChanges = stopRecordingHasPart?.();
      recordedIsPartOfChanges = stopRecordingIsPartOf?.();
    }

    if (typeof node !== 'object' || node === null) {
      throw new TypeError('Updater must return a node');
    }

    // Userland may have kept, removed, or replaced part sets, convert them back into trusted sets owned by this node.
    // Validate replaced sets before modifying anything, as both sets could be replaced by each other.
    const nextHasPart = this.#validatePartSet(node.hasPart, prevHasPart);
    const nextIsPartOf = this.#validatePartSet(node.isPartOf, prevIsPartOf);

    const hasPartChanges = this.#normalizePartSet(node, 'hasPart', prevHasPart, nextHasPart, recordedHasPartChanges);
    const isPartOfChanges = this.#normalizePartSet(
      node,
      'isPartOf',
      prevIsPartOf,
      nextIsPartOf,
      recordedIsPartOfChanges
    );

    // We are validating input, however, we are not using the result from parse because it could have rebuilt the object and throwing away private fields.
    parse(nodeSchema, node);

    const atId = node['@id'];

    if (entry) {
      // Update: "@id" is permanent.
      if (atId !== prevAtId) {
        throw new Error(`Updater must not change "@id" from "${prevAtId}" to "${atId}"`);
      }
    } else {
      // Insert: the queried identifier must be either "@id" or one of the "identifier" of the new node.
      if (atId !== identifier && !node.identifier?.has(identifier)) {
        throw new Error(`Inserted node must have "${identifier}" in either "@id" or "identifier"`);
      }

      if (this.#state.has(atId)) {
        throw new Error(`"@id" of "${atId}" is already used by another node`);
      }
    }

    // Fail-fast: nodes referenced by "hasPart"/"isPartOf" must already exist, so the graph is always consistent.
    // Only added references are checked, existing references were checked when they were added.
    this.#assertPartsExist(atId, 'hasPart', hasPartChanges.added);
    this.#assertPartsExist(atId, 'isPartOf', isPartOfChanges.added);

    const nextAliases: ReadonlySet<NodeIdentifier> = node.identifier ?? EMPTY_SET;

    // Both "@id" and "identifier" (aliases) must be unique across the whole graph.
    // - "identifier" can be updated by upsert, "@id" is permanent
    // - "@id" of this node must not be used as an alias by another node
    // - "identifier" of this node must not be used as "@id" or alias by another node
    const atIdAliasOf = this.#identifierAliasMap.get(atId);

    if (atIdAliasOf && atIdAliasOf !== atId) {
      throw new Error(`"@id" of "${atId}" is already used as "identifier" by node "${atIdAliasOf}"`);
    }

    for (const alias of nextAliases) {
      if (this.#state.has(alias)) {
        throw new Error(`"identifier" of "${alias}" is already used as "@id" by another node`);
      }

      const aliasOf = this.#identifierAliasMap.get(alias);

      if (aliasOf && aliasOf !== atId) {
        throw new Error(`"identifier" of "${alias}" is already used by node "${aliasOf}"`);
      }
    }

    // The affected node list includes itself (both @id and "identifier", including removed ones).
    affectedNodeIdentifiers.add(atId);

    for (const alias of prevAliases) {
      affectedNodeIdentifiers.add(alias);

      if (!nextAliases.has(alias)) {
        this.#identifierAliasMap.delete(alias);
      }
    }

    for (const alias of nextAliases) {
      affectedNodeIdentifiers.add(alias);
      this.#identifierAliasMap.set(alias, atId);
    }

    if (entry) {
      // Update the existing undoable node in-place, so changes can be checkpointed or restored.
      const { node: undoableNode } = entry;

      // Userland spread cloned the existing node we passed to them, we need to copy it wholly.
      if (undoableNode !== node) {
        for (const key of Object.keys(undoableNode)) {
          if (!Object.hasOwn(node, key)) {
            delete (undoableNode as Record<string, unknown>)[key];
          }
        }

        Object.assign(undoableNode, node);
      }
    } else {
      // Copy userland node into an undoable node, so userland cannot modify it without upsert.
      this.#state.set(atId, { node: createUndoable(node) });
    }

    // Auto-inverse: if this node added/removed a child, the child should add/remove this node as a parent, and vice versa.
    for (const partId of hasPartChanges.removed) {
      this.#unlinkPart(state, atId, 'hasPart', partId);
    }

    for (const partId of isPartOfChanges.removed) {
      this.#unlinkPart(state, atId, 'isPartOf', partId);
    }

    for (const partId of hasPartChanges.added) {
      this.#linkPart(state, atId, 'hasPart', partId);
    }

    for (const partId of isPartOfChanges.added) {
      this.#linkPart(state, atId, 'isPartOf', partId);
    }
  }

  /**
   * Validates the part set returned from updater.
   *
   * @returns The trusted part set if it is kept, a validated copy if it is replaced, or `undefined` if it is removed.
   */
  #validatePartSet(
    value: unknown,
    prevPartSet: NodeIdentifierSet | undefined
  ): NodeIdentifierSet | Set<NodeIdentifier> | undefined {
    if (typeof value === 'undefined') {
      return undefined;
    } else if (prevPartSet && value === prevPartSet) {
      return prevPartSet;
    }

    // Replaced by userland, the copy also isolates it from further changes by userland.
    return parse(nodeIdentifierPlainSetSchema, value);
  }

  /**
   * Converts the validated part set into a trusted part set owned by the node, the property is deleted if the set is empty.
   *
   * @returns Changes of the part set comparing to the part set before calling the updater.
   */
  #normalizePartSet(
    node: Node,
    key: PartKey,
    prevPartSet: NodeIdentifierSet | undefined,
    nextPartSet: NodeIdentifierSet | Set<NodeIdentifier> | undefined,
    recordedChanges: NodeIdentifierSetChanges | undefined
  ): NodeIdentifierSetChanges {
    if (prevPartSet && nextPartSet === prevPartSet) {
      // Kept our instance, use the recorded changes, this is O(changes).
      prevPartSet.size || delete node[key];

      return recordedChanges ?? NO_CHANGES;
    }

    if (!prevPartSet) {
      if (!nextPartSet?.size) {
        key in node && delete node[key];

        return NO_CHANGES;
      }

      const partSet = createNodeIdentifierSet(nextPartSet);

      node[key] = partSet;

      return { added: partSet, removed: EMPTY_SET };
    }

    // Removed or replaced, diff against the part set before calling the updater, this is O(n).
    let originalPartSet: ReadonlySet<NodeIdentifier> = prevPartSet;

    if (recordedChanges?.added.size || recordedChanges?.removed.size) {
      const original = new Set(prevPartSet);

      for (const partId of recordedChanges.added) {
        original.delete(partId);
      }

      for (const partId of recordedChanges.removed) {
        original.add(partId);
      }

      originalPartSet = original;
    }

    if (!nextPartSet?.size) {
      // The part set is dropped from the node, it will be restored on rollback via `setsToCheckpoint`.
      key in node && delete node[key];

      return originalPartSet.size ? { added: EMPTY_SET, removed: originalPartSet } : NO_CHANGES;
    }

    const added = nextPartSet.difference(originalPartSet);
    const removed = originalPartSet.difference(nextPartSet);

    // Keep our instance, make it equals to the replaced set.
    for (const partId of prevPartSet) {
      nextPartSet.has(partId) || deleteIdentifier(prevPartSet, partId);
    }

    for (const partId of nextPartSet) {
      addIdentifier(prevPartSet, partId);
    }

    node[key] = prevPartSet;

    return added.size || removed.size ? { added, removed } : NO_CHANGES;
  }

  /** Marks "@id" and "identifier" of the node as affected. */
  #markAffected(state: TransactionState, node: Node): void {
    const { affectedNodeIdentifiers } = state;

    for (const identifier of allIdenitifers(node)) {
      affectedNodeIdentifiers.add(identifier);
    }
  }

  /** Throws if any of the referenced "@id" does not exist in the graph. */
  #assertPartsExist(ownerAtId: NodeIdentifier, key: PartKey, partIds: ReadonlySet<NodeIdentifier>): void {
    for (const partId of partIds) {
      if (this.#state.has(partId)) {
        continue;
      } else if (this.#identifierAliasMap.has(partId)) {
        throw new Error(`"${key}" of node "${ownerAtId}" must reference "@id" instead of "identifier" of "${partId}"`);
      }

      throw new Error(`Node "${partId}" referenced by "${key}" of node "${ownerAtId}" does not exist`);
    }
  }

  /** "@id" was added to the part set of the owner node, add owner "@id" to the inverse part set of the referenced node. */
  #linkPart(state: TransactionState, ownerAtId: NodeIdentifier, key: PartKey, partId: NodeIdentifier): void {
    const partEntry = this.#queryEntryByAtId(partId);

    // Referenced node must exist, as checked by #assertPartsExist().
    if (partEntry) {
      const { node } = partEntry;
      const inverseKey = INVERSE_PART_KEY[key];
      const partSet = node[inverseKey] as NodeIdentifierSet | undefined;

      if (partSet) {
        if (!addIdentifier(partSet, ownerAtId)) {
          return;
        }

        state.partSetsToCheckpoint.add(partSet);
      } else {
        node[inverseKey] = createNodeIdentifierSet([ownerAtId]);
        state.nodesToCheckpoint.add(node);
      }

      this.#markAffected(state, node);
    }
  }

  /** "@id" was removed from the part set of the owner node, remove owner "@id" from the inverse part set of the referenced node. */
  #unlinkPart(state: TransactionState, ownerAtId: NodeIdentifier, key: PartKey, partId: NodeIdentifier): void {
    const partEntry = this.#queryEntryByAtId(partId);

    if (partEntry) {
      const { node } = partEntry;
      const inverseKey = INVERSE_PART_KEY[key];
      const partSet = node[inverseKey] as NodeIdentifierSet | undefined;

      if (!partSet || !deleteIdentifier(partSet, ownerAtId)) {
        return;
      }

      state.partSetsToCheckpoint.add(partSet);

      if (!partSet.size) {
        // The part set is dropped from the node, it will be restored on rollback via `setsToCheckpoint`.
        delete node[inverseKey];
        state.nodesToCheckpoint.add(node);
      }

      this.#markAffected(state, node);
    }
  }

  /** Maps "identifier" (alias) to "@id". */
  #identifierAliasMap = createUndoableMap<NodeIdentifier, NodeIdentifier>();
  /** Maps "@id" to graph entry. */
  #state = createUndoableMap<NodeIdentifier, GraphEntry>();

  #queryEntryByAtId(atId: NodeIdentifier): GraphEntry | undefined {
    return this.#state.get(atId);
  }

  #queryEntryByIdentifier(identifier: NodeIdentifier): GraphEntry | undefined {
    const entry = this.#queryEntryByAtId(identifier);

    if (entry) {
      return entry;
    }

    const atId = this.#identifierAliasMap.get(identifier);

    return atId && this.#queryEntryByAtId(atId);
  }

  /**
   * Query the node with either "@id" or "identifier" (alias) matching the passing argument.
   *
   * @param identifier
   * @returns The node with either "@id" or "identifier" matching the passing argument, otherwise, `undefined` if not found.
   */
  queryByIdentifier(identifier: NodeIdentifier): Node | undefined {
    identifier = parse(nodeIdentifierSchema, identifier);

    return this.#queryEntryByIdentifier(identifier)?.node;
  }

  /**
   * Iterates owning nodes of a owner.
   *
   * @param identifier node identifier of the owning node
   * @param init
   * @returns "@id" of owned nodes, sorted
   */
  getSortedPartIdentifiers(identifier: NodeIdentifier, init: GetSortedPartsInit): IterableIterator<NodeIdentifier> {
    identifier = parse(nodeIdentifierSchema, identifier);
    init = parse(getSortedPartsInitSchema, init);

    // TODO: Handle descending order, cheaply.
    return this.#queryEntryByIdentifier(identifier)?.sortedPartIds?.values() ?? EMPTY_ITERATOR;
  }
}

const getSortedPartsInitSchema = object({
  ascending: optional(boolean(), true),
  by: literal('temporal')
});

type GetSortedPartsInit = InferOutput<typeof getSortedPartsInitSchema>;

export { Graph, type GraphController, type GraphTransaction, type GraphUnderlyingSource };
