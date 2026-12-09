import { createUndoableMap, Symbol as UndoableSymbol } from '@compulim/undoability';
import { boolean, literal, object, optional, parse, type InferOutput } from 'valibot';
import assertAtIdNotUsed from './assertion/immediate/assertAtIdNotUsed.ts';
import assertAtIdUnchanged from './assertion/immediate/assertAtIdUnchanged.ts';
import assertInsertedIdentifier from './assertion/immediate/assertInsertedIdentifier.ts';
import assertNodeObject from './assertion/immediate/assertNodeObject.ts';
import assertPartExists from './assertion/postEdit/assertPartExists.ts';
import assertAliasesUnique from './assertion/postUpsert/assertAliasesUnique.ts';
import assertAtIdNotAliased from './assertion/postUpsert/assertAtIdNotAliased.ts';
import assertAtTypeNotEmpty from './assertion/postUpsert/assertAtTypeNotEmpty.ts';
import assertCustomPropertiesValid from './assertion/postUpsert/assertCustomPropertiesValid.ts';
import assertNotSelfReferenced from './assertion/postUpsert/assertNotSelfReferenced.ts';
import { type JournaledSetChanges } from './JournaledSet.ts';
import { type Node } from './Node.ts';
import {
  addPart,
  assign,
  deletePart,
  NodeImpl,
  update,
  type NodeCommit,
  type NodeUpdateResult,
  type PartKey
} from './NodeImpl.ts';
import { EMPTY_ITERATOR, EMPTY_SET } from './noOp.ts';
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
  /** Saves or discards changes made to the node, obtained when the node is inserted. */
  readonly commit: NodeCommit;
  readonly node: NodeImpl;
  // Pre-sorted child IDs. Do insertion sort when a new child is being owned and sort by its "temporal" property.
  // TODO: Consider using a jump list for quick searching. If jump list is desirable, then build an OM for that.
  sortedPartIds?: readonly NodeIdentifier[] | undefined;
};

/** A part referenced before the referenced node exists, the referenced node could be inserted later in the same transaction. */
type PendingLink = {
  readonly key: PartKey;
  readonly ownerAtId: NodeIdentifier;
};

type TransactionState = {
  readonly affectedNodeIdentifiers: Set<NodeIdentifier>;
  /** Commit functions of nodes modified during this transaction, they will be checkpointed on success or restored on failure. */
  readonly nodesToCommit: Set<NodeCommit>;
  /**
   * Auto-inverse of these parts are linked when the referenced node is inserted, keyed by "@id" of the referenced node.
   * Parts still referencing a non-existent node when the transaction is committed fail the transaction.
   *
   * Links of the same referenced node are keyed by JSON of `[key, ownerAtId]`, so a part referenced multiple times is linked once.
   */
  readonly pendingLinks: Map<NodeIdentifier, Map<string, PendingLink>>;
  /**
   * Nodes modified by `upsert()` during this transaction, assertions are re-run on them when the transaction is committed.
   *
   * Maps to keys of custom properties modified during the transaction, the set is live and owned by the node.
   */
  readonly touchedNodes: Map<NodeImpl, ReadonlySet<string>>;
};

const PART_KEYS = Object.freeze(['hasPart', 'isPartOf'] as const);

const INVERSE_PART_KEY = Object.freeze({ [PART_KEYS[0]]: PART_KEYS[1], [PART_KEYS[1]]: PART_KEYS[0] } as const);

/** Composes net changes of 2 consecutive sessions into net changes of both. */
function composeChanges<T>(first: JournaledSetChanges<T>, second: JournaledSetChanges<T>): JournaledSetChanges<T> {
  if (!second.added.size && !second.removed.size) {
    return first;
  } else if (!first.added.size && !first.removed.size) {
    return second;
  }

  const added = new Set(first.added);
  const removed = new Set(first.removed);

  for (const value of second.removed) {
    added.delete(value) || removed.add(value);
  }

  for (const value of second.added) {
    removed.delete(value) || added.add(value);
  }

  return { added, removed };
}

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
          nodesToCommit: new Set(),
          pendingLinks: new Map(),
          touchedNodes: new Map()
        };

        // Errors thrown by upsert() and delete() do not revert changes, userland could catch and fix them in the same transaction.
        // When the transactor returns, post-upsert assertions are re-run, the graph must be consistent after a successful edit().
        // If anything throws, the whole graph is restored, userland cannot stop it, they need to rerun the whole edit().
        let updating = false;

        const assertCallable = (): void => {
          if (updating) {
            throw new Error('upsert() and delete() cannot be called inside an updater');
          }
        };

        this.#editing = true;

        try {
          transactor({
            delete: identifier => {
              assertCallable();

              return this.#delete(state, identifier);
            },
            upsert: (identifier, updater) => {
              assertCallable();

              this.#upsert(state, identifier, node => {
                updating = true;

                try {
                  return updater(node);
                } finally {
                  updating = false;
                }
              });
            }
          });

          this.#assertTransaction(state);
        } catch (error) {
          // Uncaught errors and assertion errors roll back the whole transaction.
          for (const commit of state.nodesToCommit) {
            commit('restore');
          }

          this.#identifierAliasMap[UndoableSymbol.restore]();
          this.#state[UndoableSymbol.restore]();

          throw error;
        } finally {
          this.#editing = false;
        }

        // Transactor returned and assertions passed, checkpoint all affected nodes and data structure.
        for (const commit of state.nodesToCommit) {
          commit('checkpoint');
        }

        this.#identifierAliasMap[UndoableSymbol.checkpoint]();
        this.#state[UndoableSymbol.checkpoint]();

        const { affectedNodeIdentifiers } = state;

        // Affected node identifiers include identifiers that are being obsoleted in the latest checkpoint, we cannot simply derive it from `nodesToCommit`.
        this.dispatchEvent(new GraphChangeEvent('change', { affectedNodeIdentifiers }));

        return Object.freeze(affectedNodeIdentifiers);
      }
    });
  }

  /** Maps "identifier" (alias) to "@id". */
  #identifierAliasMap = createUndoableMap<NodeIdentifier, NodeIdentifier>();
  /** Maps "@id" to graph entry. */
  #state = createUndoableMap<NodeIdentifier, GraphEntry>();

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
        this.#releaseAlias(atId, alias);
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

    const { affectedNodeIdentifiers, nodesToCommit } = state;
    const entry = this.#queryEntryByIdentifier(identifier);
    let node: NodeImpl;
    let changes: NodeUpdateResult['changes'];
    // Returned node is checked before it is applied, it is not applied if it would fail post-upsert assertions.
    let checked = false;
    // Errors thrown by the updater are rethrown after changes made before the error are applied to the graph.
    let updaterError: { error: unknown } | undefined;

    if (entry) {
      node = entry.node;

      const atId = node['@id'];
      let nextNode: Node | undefined;

      // Updater may modify the existing node in-place, it must be restored if the transaction is rolled back.
      nodesToCommit.add(entry.commit);

      // In-place changes are never reverted, changes made before the error are applied to the graph and asserted.
      changes = update(node, () => {
        try {
          const returnedNode = updater(node);

          if (returnedNode !== node) {
            assertNodeObject(returnedNode);
            assertAtIdUnchanged(atId, returnedNode['@id']);

            // Userland spread cloned the existing node we passed to them, we need to copy it wholly.
            nextNode = returnedNode;
          }
        } catch (error) {
          updaterError = { error };
        }
      }).changes;

      if (nextNode) {
        const inPlaceChanges = changes;
        const returnedNode = nextNode;

        // Returned node is applied in one shot, only if it passes all assertions, otherwise, only in-place changes are kept.
        try {
          const { changes: assignChanges } = update(node, () =>
            // Containers shared with the existing node are not validated by assign(), assert in-place changes made to them.
            assign(node, returnedNode, () => this.#assertNode(returnedNode, inPlaceChanges.customKeys))
          );

          changes = this.#composeNodeChanges(inPlaceChanges, assignChanges);
          checked = true;
        } catch (error) {
          updaterError = { error };
        }
      }
    } else {
      const init = updater(undefined);

      assertNodeObject(init);
      assertAtIdNotUsed(init['@id'], this.#state);

      // Copy userland node into our node, so userland cannot modify it without upsert.
      // The node is checked before it is added to the graph, if anything throws, the node is discarded.
      node = new NodeImpl(init['@id']);

      const result = update(node, () =>
        assign(node, init, () => {
          assertInsertedIdentifier(init, identifier);
          this.#assertNode(init, EMPTY_SET);
        })
      );

      changes = result.changes;
      checked = true;

      // New node must be checkpointed on success, otherwise, its initial values would be restored on next failure.
      nodesToCommit.add(result.commit);
      this.#state.set(node['@id'], { commit: result.commit, node });
      this.#resolvePendingLinks(state, node['@id']);
    }

    const atId = node['@id'];

    state.touchedNodes.set(node, changes.customKeys);

    // The affected node list includes itself (both @id and "identifier", including removed ones).
    this.#markAffected(state, node);

    for (const alias of changes.identifier.removed) {
      affectedNodeIdentifiers.add(alias);
      this.#releaseAlias(atId, alias);
    }

    this.#claimAliases(atId, node.identifier);

    // Auto-inverse: if this node added/removed a child, the child should add/remove this node as a parent, and vice versa.
    for (const partId of changes.hasPart.removed) {
      this.#unlinkPart(state, atId, 'hasPart', partId);
    }

    for (const partId of changes.isPartOf.removed) {
      this.#unlinkPart(state, atId, 'isPartOf', partId);
    }

    for (const partId of changes.hasPart.added) {
      this.#linkPart(state, atId, 'hasPart', partId);
    }

    for (const partId of changes.isPartOf.added) {
      this.#linkPart(state, atId, 'isPartOf', partId);
    }

    // Assertion error wins over updater error (if any), as it describes what needs to be fixed before committing.
    // Checked node passed the same assertions before it was applied.
    checked || this.#assertNode(node, changes.customKeys);

    if (updaterError) {
      throw updaterError.error;
    }
  }

  /**
   * Post-upsert: throws if the node is invalid, or conflicts with other nodes of the graph.
   *
   * The node could be a userland node not applied yet, its aliases are not claimed yet.
   *
   * @param customKeys Keys of custom properties modified during the transaction, other properties are asserted wholly.
   */
  #assertNode(node: Node, customKeys: ReadonlySet<string>): void {
    const atId = node['@id'];
    const aliasMap = this.#identifierAliasMap;

    assertAtTypeNotEmpty(node);
    assertCustomPropertiesValid(node, customKeys);
    assertNotSelfReferenced(node);

    // Both "@id" and "identifier" (aliases) must be unique across the whole graph.
    assertAtIdNotAliased(atId, aliasMap);
    node.identifier && assertAliasesUnique(atId, node.identifier, this.#state, aliasMap);
  }

  /** Post-edit: re-runs post-upsert assertions on nodes touched during the transaction, and asserts all parts exist. */
  #assertTransaction(state: TransactionState): void {
    const aliasMap = this.#identifierAliasMap;
    const nodes = this.#state;

    for (const [node, customKeys] of state.touchedNodes) {
      const atId = node['@id'];

      if (nodes.get(atId)?.node !== node) {
        // The node is deleted.
        continue;
      }

      // Aliases could be released by conflicting nodes later in the transaction, claim them before asserting.
      this.#claimAliases(atId, node.identifier);

      // Immediate assertions are not re-run, every write is either validated when written, or by post-upsert assertions.
      this.#assertNode(node, customKeys);
    }

    // References to existing nodes are always linked, only pending links could reference non-existent nodes.
    // Skip parts no longer referenced, e.g. removed by userland, or the owner node is deleted.
    for (const [partId, pendingLinks] of state.pendingLinks) {
      for (const { key, ownerAtId } of pendingLinks.values()) {
        nodes.get(ownerAtId)?.node[key]?.has(partId) && assertPartExists(ownerAtId, key, partId, nodes, aliasMap);
      }
    }
  }

  /** Composes net changes of the in-place update and the update applying the returned node. */
  #composeNodeChanges(
    first: NodeUpdateResult['changes'],
    second: NodeUpdateResult['changes']
  ): NodeUpdateResult['changes'] {
    return {
      customKeys: second.customKeys,
      hasPart: composeChanges(first.hasPart, second.hasPart),
      identifier: composeChanges(first.identifier, second.identifier),
      isPartOf: composeChanges(first.isPartOf, second.isPartOf)
    };
  }

  /** Maps aliases to the node, unless they are already used by other nodes, conflicts are thrown by assertions. */
  #claimAliases(atId: NodeIdentifier, aliases: Iterable<NodeIdentifier> | undefined): void {
    if (aliases) {
      const aliasMap = this.#identifierAliasMap;

      for (const alias of aliases) {
        this.#state.has(alias) || aliasMap.has(alias) || aliasMap.set(alias, atId);
      }
    }
  }

  /** Unmaps the alias, only if it is mapped to the node, it could be used by another node when the node failed to claim it. */
  #releaseAlias(atId: NodeIdentifier, alias: NodeIdentifier): void {
    this.#identifierAliasMap.get(alias) === atId && this.#identifierAliasMap.delete(alias);
  }

  /** "@id" was added to the part set of the owner node, add owner "@id" to the inverse part set of the referenced node. */
  #linkPart(state: TransactionState, ownerAtId: NodeIdentifier, key: PartKey, partId: NodeIdentifier): void {
    if (partId === ownerAtId) {
      // Self-reference is invalid and will be thrown by assertions, do not link it.
      return;
    }

    const partEntry = this.#queryEntryByAtId(partId);

    if (!partEntry) {
      // Node could be inserted later in the same transaction, link it when inserted, otherwise, it fails when committed.
      const pendingLinks = state.pendingLinks.get(partId) ?? new Map<string, PendingLink>();
      const pendingLinkKey = JSON.stringify([key, ownerAtId]);

      pendingLinks.size || state.pendingLinks.set(partId, pendingLinks);
      pendingLinks.has(pendingLinkKey) || pendingLinks.set(pendingLinkKey, { key, ownerAtId });
    } else if (addPart(partEntry.node, INVERSE_PART_KEY[key], ownerAtId)) {
      state.nodesToCommit.add(partEntry.commit);
      this.#markAffected(state, partEntry.node);
    }
  }

  /** The node is inserted, links parts referencing it before it was inserted, unless the part was removed afterward. */
  #resolvePendingLinks(state: TransactionState, atId: NodeIdentifier): void {
    const pendingLinks = state.pendingLinks.get(atId);

    if (pendingLinks) {
      state.pendingLinks.delete(atId);

      for (const { key, ownerAtId } of pendingLinks.values()) {
        this.#state.get(ownerAtId)?.node[key]?.has(atId) && this.#linkPart(state, ownerAtId, key, atId);
      }
    }
  }

  /** "@id" was removed from the part set of the owner node, remove owner "@id" from the inverse part set of the referenced node. */
  #unlinkPart(state: TransactionState, ownerAtId: NodeIdentifier, key: PartKey, partId: NodeIdentifier): void {
    const partEntry = this.#queryEntryByAtId(partId);

    if (partEntry && deletePart(partEntry.node, INVERSE_PART_KEY[key], ownerAtId)) {
      state.nodesToCommit.add(partEntry.commit);
      this.#markAffected(state, partEntry.node);
    }
  }

  /** Marks "@id" and "identifier" of the node as affected. */
  #markAffected(state: TransactionState, node: NodeImpl): void {
    const { affectedNodeIdentifiers } = state;

    for (const identifier of allIdenitifers(node)) {
      affectedNodeIdentifiers.add(identifier);
    }
  }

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
