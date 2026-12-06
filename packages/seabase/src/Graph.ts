import { createUndoable, createUndoableMap, Symbol as UndoableSymbol, type Undoable } from '@compulim/undoability';
import { boolean, literal, object, optional, parse, set, type InferOutput } from 'valibot';
import { EMPTY_ITERATOR } from './noOp.ts';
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
import { nodeSchema, type Node } from './schema/Node.ts';
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier.ts';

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

/** "@id" of nodes which must be added to "hasPart"/"isPartOf" of a node when it is inserted later in the transaction. */
type PendingParts = { hasPart?: Set<NodeIdentifier> | undefined; isPartOf?: Set<NodeIdentifier> | undefined };

type TransactionState = {
  readonly affectedNodeIdentifiers: Set<NodeIdentifier>;
  /** Nodes modified during this transaction, they will be checkpointed on success or restored on failure. */
  readonly nodesToCheckpoint: Set<Undoable<Node>>;
  /**
   * References to nodes which do not exist yet, keyed by "@id" of the referenced node.
   *
   * All of them must be resolved (inserted or unreferenced) at commit time. Lazily created.
   */
  pending: Map<NodeIdentifier, PendingParts> | undefined;
  /** Part sets modified during this transaction, they will be checkpointed on success or restored on failure. */
  readonly setsToCheckpoint: Set<NodeIdentifierSet>;
};

const INVERSE_PART_KEY = Object.freeze({ hasPart: 'isPartOf', isPartOf: 'hasPart' } as const);

const PART_KEYS: readonly PartKey[] = Object.freeze(['hasPart', 'isPartOf']);

const EMPTY_SET: ReadonlySet<NodeIdentifier> = Object.freeze(new Set<NodeIdentifier>());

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
          pending: undefined,
          setsToCheckpoint: new Set()
        };

        // A failed upsert()/delete() may have partially modified the graph, the transaction must not be committed.
        let failure: { error: unknown } | undefined;
        let updating = false;

        const assertNotUpdating = (): void => {
          if (updating) {
            throw new Error('upsert() and delete() cannot be called inside an updater');
          }
        };

        this.#editing = true;

        try {
          transactor({
            delete: identifier => {
              assertNotUpdating();

              try {
                return this.#delete(state, identifier);
              } catch (error) {
                failure ??= { error };

                throw error;
              }
            },
            upsert: (identifier, updater) => {
              assertNotUpdating();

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
                failure ??= { error };

                throw error;
              }
            }
          });

          if (failure) {
            throw new Error('Transaction cannot be committed after a failed upsert() or delete()', {
              cause: failure.error
            });
          }

          // Consistency at commit time: all nodes referenced by "hasPart"/"isPartOf" must exist in the graph.
          // Only references made during this transaction are checked, the graph was consistent before the transaction.
          if (state.pending) {
            for (const [atId, pendingParts] of state.pending) {
              for (const key of PART_KEYS) {
                for (const referrerAtId of pendingParts[key] ?? EMPTY_SET) {
                  throw new Error(
                    `Node "${atId}" referenced by "${INVERSE_PART_KEY[key]}" of node "${referrerAtId}" does not exist`
                  );
                }
              }
            }
          }
        } catch (error) {
          for (const node of state.nodesToCheckpoint) {
            node[UndoableSymbol.restore]();
          }

          for (const partSet of state.setsToCheckpoint) {
            restoreNodeIdentifierSet(partSet);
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

        for (const partSet of state.setsToCheckpoint) {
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

    for (const alias of node.identifier ?? EMPTY_SET) {
      state.affectedNodeIdentifiers.add(alias);
      this.#identifierAliasMap.delete(alias);
    }

    // Auto-inverse: parents no longer have this node as a child, and children no longer have this node as a parent.
    // The deleted node itself is not modified, it is restored with the state on rollback.
    for (const key of PART_KEYS) {
      for (const partId of node[key] ?? EMPTY_SET) {
        this.#unlinkPart(state, atId, key, partId);
      }
    }

    this.#state.delete(atId);

    return true;
  }

  #upsert(state: TransactionState, identifier: NodeIdentifier, updater: (node: Node | undefined) => Node): void {
    identifier = parse(nodeIdentifierSchema, identifier);

    const { affectedNodeIdentifiers, nodesToCheckpoint, setsToCheckpoint } = state;
    const entry = this.#queryEntryByIdentifier(identifier);

    // Updater may modify the existing undoable node in-place, it must be restored if anything failed.
    entry && nodesToCheckpoint.add(entry.node);

    // Snapshot before calling updater, as updater may modify the existing node in-place.
    const prevAtId = entry?.node['@id'];
    const prevAliases: readonly NodeIdentifier[] = Array.from(entry?.node.identifier ?? []);
    const prevHasPart = entry?.node.hasPart as NodeIdentifierSet | undefined;
    const prevIsPartOf = entry?.node.isPartOf as NodeIdentifierSet | undefined;

    // Userland can only modify part sets of this node while they are being recorded, i.e. inside the updater.
    // Changes made by userland are journaled in the set, it must be restored if anything failed.
    prevHasPart && setsToCheckpoint.add(prevHasPart);
    prevIsPartOf && setsToCheckpoint.add(prevIsPartOf);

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

    let nextEntry: GraphEntry;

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

      nextEntry = entry;
    } else {
      // Copy userland node into an undoable node, so userland cannot modify it without upsert.
      nextEntry = { node: createUndoable(node) };

      this.#state.set(atId, nextEntry);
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

    // Other nodes referenced this node before it was inserted, add them to this node.
    const pendingParts = !entry && state.pending?.get(atId);

    if (pendingParts) {
      state.pending?.delete(atId);

      for (const key of PART_KEYS) {
        for (const partId of pendingParts[key] ?? EMPTY_SET) {
          this.#addPart(state, nextEntry, key, partId);
        }
      }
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

    affectedNodeIdentifiers.add(node['@id']);

    for (const alias of node.identifier ?? EMPTY_SET) {
      affectedNodeIdentifiers.add(alias);
    }
  }

  /** Adds the "@id" into the part set of the node, without auto-inverse. */
  #addPart(state: TransactionState, entry: GraphEntry, key: PartKey, partId: NodeIdentifier): void {
    const { node } = entry;
    const partSet = node[key] as NodeIdentifierSet | undefined;

    if (partSet) {
      if (!addIdentifier(partSet, partId)) {
        return;
      }

      state.setsToCheckpoint.add(partSet);
    } else {
      node[key] = createNodeIdentifierSet([partId]);
      state.nodesToCheckpoint.add(node);
    }

    this.#markAffected(state, node);
  }

  /** Deletes the "@id" from the part set of the node, without auto-inverse. */
  #deletePart(state: TransactionState, entry: GraphEntry, key: PartKey, partId: NodeIdentifier): void {
    const { node } = entry;
    const partSet = node[key] as NodeIdentifierSet | undefined;

    if (!partSet || !deleteIdentifier(partSet, partId)) {
      return;
    }

    state.setsToCheckpoint.add(partSet);

    if (!partSet.size) {
      // The part set is dropped from the node, it will be restored on rollback via `setsToCheckpoint`.
      delete node[key];
      state.nodesToCheckpoint.add(node);
    }

    this.#markAffected(state, node);
  }

  /** "@id" was added to the part set of the owner node, add owner "@id" to the inverse part set of the referenced node. */
  #linkPart(state: TransactionState, ownerAtId: NodeIdentifier, key: PartKey, partId: NodeIdentifier): void {
    const inverseKey = INVERSE_PART_KEY[key];
    const partEntry = this.#queryEntryByAtId(partId);

    if (partEntry) {
      this.#addPart(state, partEntry, inverseKey, ownerAtId);
    } else if (this.#identifierAliasMap.has(partId)) {
      throw new Error(`"${key}" of node "${ownerAtId}" must reference "@id" instead of "identifier" of "${partId}"`);
    } else {
      // The referenced node does not exist yet, it must be inserted before commit.
      const pending = (state.pending ??= new Map());
      let pendingParts = pending.get(partId);

      pendingParts || pending.set(partId, (pendingParts = {}));

      (pendingParts[inverseKey] ??= new Set()).add(ownerAtId);
    }
  }

  /** "@id" was removed from the part set of the owner node, remove owner "@id" from the inverse part set of the referenced node. */
  #unlinkPart(state: TransactionState, ownerAtId: NodeIdentifier, key: PartKey, partId: NodeIdentifier): void {
    const inverseKey = INVERSE_PART_KEY[key];
    const partEntry = this.#queryEntryByAtId(partId);

    if (partEntry) {
      this.#deletePart(state, partEntry, inverseKey, ownerAtId);
    } else {
      const { pending } = state;
      const pendingParts = pending?.get(partId);
      const pendingPartSet = pendingParts?.[inverseKey];

      if (pendingParts && pendingPartSet?.delete(ownerAtId) && !pendingPartSet.size) {
        pendingParts[inverseKey] = undefined;

        pendingParts[key]?.size || pending?.delete(partId);
      }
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
