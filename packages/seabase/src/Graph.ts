import { Symbol as UndoableSymbol, UndoableUnorderedMap } from '@compulim/undoability';
import { boolean, literal, object, optional, parse, type InferOutput } from 'valibot';
import assertAtIdNotUsed from './assertion/immediate/assertAtIdNotUsed.ts';
import assertAtTypeNotEmpty from './assertion/postEdit/assertAtTypeNotEmpty.ts';
import assertNotSelfReferenced from './assertion/postEdit/assertNotSelfReferenced.ts';
import assertPartExists from './assertion/postEdit/assertPartExists.ts';
import { type Node } from './Node.ts';
import {
  addPart as nodeAddPart,
  commit as nodeCommit,
  deletePart as nodeDeletePart,
  housekeep as nodeHousekeep,
  NodeImpl,
  isDeleted as nodeIsDeleted,
  markDeleted as nodeMarkDeleted,
  type LinkPropertyKey,
  type NodeOwner,
  type PartPropertyKey
} from './NodeImpl.ts';
import { EMPTY_ITERATOR } from './noOp.ts';
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier.ts';
import allIdenitifers from './schema/private/allIdentifiers.ts';

type GraphTransaction = {
  /**
   * Deletes the node with either "@id" or "identifier" matching the passing argument, effective immediately.
   *
   * Parts referencing the node are removed from other nodes (auto-inverse). Any property access on the deleted node
   * instance will throw, unless the `edit()` failed.
   *
   * @returns `true` if the node is deleted, otherwise, `false` if not found.
   */
  deleteNode(identifier: NodeIdentifier): boolean;
  /**
   * Inserts a new node with the "@id", effective immediately, throws if "@id" is already used by another node.
   *
   * The node is empty, "@type" must be filled before `edit()` ends.
   */
  insertNode(atId: NodeIdentifier): Node;
};

type GraphController = {
  /**
   * Edits the graph. Inside the transactor, all nodes of the graph are writable, regardless where they are queried.
   *
   * - Invalid values are thrown immediately when written (fail-fast), nothing is written
   * - When the transactor returns, nodes are housekept (e.g. sparse arrays compacted) and the whole graph is asserted
   * - If the transactor throws or assertions fail, the whole graph is restored to the last known good state
   * - Node instances could be carried across `edit()`, nodes are locked outside of `edit()`
   *
   * @returns "@id" and "identifier" of nodes affected by the edit, including removed ones.
   */
  edit(transactor: (transaction: GraphTransaction) => void): ReadonlySet<NodeIdentifier>;
};

type GraphUnderlyingSource = {
  start(controller: GraphController): void;
};

type GraphEntry = {
  readonly node: NodeImpl;
  // Pre-sorted child IDs. Do insertion sort when a new child is being owned and sort by its "temporal" property.
  // TODO: Consider using a jump list for quick searching. If jump list is desirable, then build an OM for that.
  sortedPartIds?: readonly NodeIdentifier[] | undefined;
};

/** A part referenced before the referenced node exists, the referenced node could be inserted later in the same transaction. */
type PendingLink = {
  readonly key: PartPropertyKey;
  readonly ownerAtId: NodeIdentifier;
};

type TransactionState = {
  readonly affectedNodeIdentifiers: Set<NodeIdentifier>;
  /**
   * Auto-inverse of these parts are linked when the referenced node is inserted, keyed by "@id" of the referenced node.
   * Parts still referencing a non-existent node when the transaction ends fail the transaction.
   *
   * Links of the same referenced node are keyed by JSON of `[key, ownerAtId]`, so a part referenced multiple times is linked once.
   */
  readonly allPendingLinks: Map<NodeIdentifier, Map<string, PendingLink>>;
  /**
   * Identifiers ("@id" or "identifier") touched during this transaction, mapped to "@id" of nodes currently holding them.
   *
   * Holders are ordered by time of claim, a node holds its "@id" if the holder is the identifier itself.
   * The alias map is not modified until the transaction ends, conflicts (multiple holders) are thrown when it ends.
   */
  readonly dirtyIdentifiers: Map<NodeIdentifier, Set<NodeIdentifier>>;
  /**
   * Nodes modified during this transaction, including nodes modified by auto-inverse and deleted nodes.
   *
   * They are housekept and asserted when the transactor returns, then checkpointed on success or restored on failure.
   */
  readonly dirtyNodes: Set<NodeImpl>;
};

const PART_KEYS = Object.freeze(['hasPart', 'isPartOf'] as const);

const INVERSE_PART_KEYS = Object.freeze({ [PART_KEYS[0]]: PART_KEYS[1], [PART_KEYS[1]]: PART_KEYS[0] } as const);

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

    // Nodes call the owner on every write and on changes to "hasPart", "identifier", and "isPartOf".
    this.#nodeOwner = {
      beforeWrite: node => {
        this.#assertEditing().dirtyNodes.add(node);
      },
      onAdd: (node, key, value) => this.#onLinkChange(node, key, value, true),
      onDelete: (node, key, value) => this.#onLinkChange(node, key, value, false)
    };

    graphSource.start({ edit: transactor => this.#edit(transactor) });
  }

  /** Maps "identifier" (alias) to "@id". */
  #identifierAliasMap = new UndoableUnorderedMap<NodeIdentifier, NodeIdentifier>();
  #nodeOwner: NodeOwner;
  /** Maps "@id" to graph entry. */
  #store = new UndoableUnorderedMap<NodeIdentifier, GraphEntry>();
  /** State of the current `edit()`, `undefined` if not editing. */
  #transaction: TransactionState | undefined;

  #assertEditing(): TransactionState {
    const transaction = this.#transaction;

    if (!transaction) {
      throw new Error('Node can only be modified inside edit()');
    }

    return transaction;
  }

  #edit(transactor: (transaction: GraphTransaction) => void): ReadonlySet<NodeIdentifier> {
    if (this.#transaction) {
      throw new Error('edit() cannot be called inside another edit()');
    }

    const state: TransactionState = {
      affectedNodeIdentifiers: new Set(),
      allPendingLinks: new Map(),
      dirtyIdentifiers: new Map(),
      dirtyNodes: new Set()
    };

    // The transaction object could be leaked out of the transactor, it must not work after the transactor returned.
    const assertActive = (): void => {
      if (this.#transaction !== state) {
        throw new Error('Transaction has already ended');
      }
    };

    this.#transaction = state;

    // Errors thrown by setters, insertNode() and deleteNode() do not revert changes, userland could catch and fix them.
    // When the transactor returns, the whole graph is asserted, it must be consistent after a successful edit().
    // If anything throws, the whole graph is restored, userland cannot stop it, they need to rerun the whole edit().
    try {
      transactor({
        deleteNode: identifier => {
          assertActive();

          return this.#deleteNode(state, identifier);
        },
        insertNode: atId => {
          assertActive();

          return this.#insertNode(state, atId);
        }
      });

      this.#finalizeTransaction(state);
    } catch (error) {
      for (const node of state.dirtyNodes) {
        nodeCommit(node, UndoableSymbol.restore);
      }

      this.#identifierAliasMap[UndoableSymbol.restore]();
      this.#store[UndoableSymbol.restore]();

      throw error;
    } finally {
      this.#transaction = undefined;
    }

    // Transactor returned and assertions passed, checkpoint all affected nodes and data structure.
    for (const node of state.dirtyNodes) {
      nodeCommit(node, UndoableSymbol.checkpoint);
    }

    this.#identifierAliasMap[UndoableSymbol.checkpoint]();
    this.#store[UndoableSymbol.checkpoint]();

    const { affectedNodeIdentifiers } = state;

    this.dispatchEvent(new GraphChangeEvent('change', { affectedNodeIdentifiers }));

    return Object.freeze(affectedNodeIdentifiers);
  }

  #deleteNode(state: TransactionState, identifier: NodeIdentifier): boolean {
    identifier = parse(nodeIdentifierSchema, identifier);

    const entry = this.#queryEntryByIdentifier(identifier);

    if (!entry) {
      return false;
    }

    const { node } = entry;
    const atId = node['@id'];

    this.#markAffected(state, node);

    if (node.identifier) {
      for (const alias of node.identifier) {
        this.#touchIdentifier(state, alias).delete(atId);
      }
    }

    this.#touchIdentifier(state, atId).delete(atId);

    // Auto-inverse: parents no longer have this node as a child, and children no longer have this node as a parent.
    // The deleted node itself is not modified, it is restored as-is on rollback.
    for (const partKey of PART_KEYS) {
      const partIds = node[partKey];

      if (partIds) {
        for (const partId of partIds) {
          this.#unlinkPart(state, atId, partKey, partId);
        }
      }
    }

    this.#store.delete(atId);

    // Deletion is restored on rollback.
    state.dirtyNodes.add(node);
    nodeMarkDeleted(node);

    return true;
  }

  #insertNode(state: TransactionState, atId: NodeIdentifier): Node {
    atId = parse(nodeIdentifierSchema, atId);

    // "@id" is permanent, using a "@id" of another node is never temporal, fail fast.
    assertAtIdNotUsed(atId, this.#store);

    const node = new NodeImpl(atId, this.#nodeOwner);

    // Claims after existing holders, if any, it conflicts with them.
    this.#touchIdentifier(state, atId).add(atId);

    // New node is restored as deleted on rollback.
    state.dirtyNodes.add(node);
    this.#store.set(atId, { node });
    this.#resolvePendingLinks(state, atId);

    return node;
  }

  /** Called by node when an identifier is added to or removed from its "hasPart", "identifier", or "isPartOf". */
  #onLinkChange(node: NodeImpl, key: LinkPropertyKey, value: NodeIdentifier, added: boolean): void {
    const state = this.#assertEditing();
    const atId = node['@id'];

    if (key === 'identifier') {
      state.affectedNodeIdentifiers.add(value);
      const holderAtIds = this.#touchIdentifier(state, value);

      added ? holderAtIds.add(atId) : holderAtIds.delete(atId);
    } else {
      // Auto-inverse: if this node added/removed a child, the child should add/remove this node as a parent, and vice versa.
      added ? this.#linkPart(state, atId, key, value) : this.#unlinkPart(state, atId, key, value);
    }
  }

  /** When the transactor returns: housekeeps and asserts modified nodes, and asserts all parts exist. */
  #finalizeTransaction(state: TransactionState): void {
    const aliasMap = this.#identifierAliasMap;
    const nodes = this.#store;

    for (const node of state.dirtyNodes) {
      if (!nodeIsDeleted(node)) {
        nodeHousekeep(node);
        this.#markAffected(state, node);
      }
    }

    for (const node of state.dirtyNodes) {
      nodeIsDeleted(node) || this.#assertNodeIntegrity(node);
    }

    // Both "@id" and "identifier" (aliases) must be unique across the whole graph.
    for (const [identifier, holderAtIds] of state.dirtyIdentifiers) {
      const holderAtId = getSingleHolder(identifier, holderAtIds);

      // Delete from `aliasMap` is because "holderAtIds === identifier" means "this identifier is not an alias but @id, we don't keep @id in `aliasMap`".
      holderAtId && holderAtId !== identifier ? aliasMap.set(identifier, holderAtId) : aliasMap.delete(identifier);
    }

    // References to existing nodes are always linked, only pending links could reference non-existent nodes.
    // Skip parts no longer referenced, e.g. removed by userland, or the owner node is deleted.
    for (const [partId, pendingLinks] of state.allPendingLinks) {
      for (const { key, ownerAtId } of pendingLinks.values()) {
        nodes.get(ownerAtId)?.node[key]?.has(partId) && assertPartExists(ownerAtId, key, partId, nodes, aliasMap);
      }
    }
  }

  /**
   * Post-edit: throws if the node is invalid. Conflicts with other nodes are asserted separately.
   *
   * Immediate (fail-fast) assertions are not re-run, every write is validated when written. Custom properties are not
   * asserted.
   */
  #assertNodeIntegrity(node: NodeImpl): void {
    assertAtTypeNotEmpty(node);
    assertNotSelfReferenced(node);
  }

  /** Returns current holders of the identifier, seeded with the node holding it when first touched in this transaction. */
  #touchIdentifier(state: TransactionState, identifier: NodeIdentifier): Set<NodeIdentifier> {
    let holderAtIds = state.dirtyIdentifiers.get(identifier);

    if (!holderAtIds) {
      // Untouched identifiers are consistent, they are held by at most one node, either as "@id" or alias.
      const holderAtId = this.#store.has(identifier) ? identifier : this.#identifierAliasMap.get(identifier);

      holderAtIds = new Set(holderAtId ? [holderAtId] : []);
      state.dirtyIdentifiers.set(identifier, holderAtIds);
    }

    return holderAtIds;
  }

  /** "@id" was added to the part set of the owner node, add owner "@id" to the inverse part set of the referenced node. */
  #linkPart(state: TransactionState, ownerAtId: NodeIdentifier, key: PartPropertyKey, partId: NodeIdentifier): void {
    const partEntry = this.#store.get(partId);

    if (!partEntry) {
      // Node could be inserted later in the same transaction, link it when inserted, otherwise, it fails when the transaction ends.
      const pendingLinks = state.allPendingLinks.get(partId) ?? new Map<string, PendingLink>();
      const pendingLinkKey = JSON.stringify([key, ownerAtId]);

      pendingLinks.size || state.allPendingLinks.set(partId, pendingLinks);
      pendingLinks.has(pendingLinkKey) || pendingLinks.set(pendingLinkKey, { key, ownerAtId });
    } else if (nodeAddPart(partEntry.node, INVERSE_PART_KEYS[key], ownerAtId)) {
      state.dirtyNodes.add(partEntry.node);
    }
  }

  /** The node is inserted, links parts referencing it before it was inserted, unless the part was removed afterward. */
  #resolvePendingLinks(state: TransactionState, atId: NodeIdentifier): void {
    const pendingLinks = state.allPendingLinks.get(atId);

    if (pendingLinks) {
      state.allPendingLinks.delete(atId);

      for (const { key, ownerAtId } of pendingLinks.values()) {
        this.#store.get(ownerAtId)?.node[key]?.has(atId) && this.#linkPart(state, ownerAtId, key, atId);
      }
    }
  }

  /** "@id" was removed from the part set of the owner node, remove owner "@id" from the inverse part set of the referenced node. */
  #unlinkPart(state: TransactionState, ownerAtId: NodeIdentifier, key: PartPropertyKey, partId: NodeIdentifier): void {
    const partEntry = this.#store.get(partId);

    if (partEntry && nodeDeletePart(partEntry.node, INVERSE_PART_KEYS[key], ownerAtId)) {
      state.dirtyNodes.add(partEntry.node);
    }
  }

  /** Marks "@id" and "identifier" of the node as affected. */
  #markAffected(state: TransactionState, node: NodeImpl): void {
    const { affectedNodeIdentifiers } = state;

    for (const identifier of allIdenitifers(node)) {
      affectedNodeIdentifiers.add(identifier);
    }
  }

  #queryEntryByIdentifier(identifier: NodeIdentifier): GraphEntry | undefined {
    // Touched inside edit(): holders are exact, including "@id", throw if ambiguous.
    const holderAtIds = this.#transaction?.dirtyIdentifiers.get(identifier);

    if (holderAtIds) {
      const holderAtId = getSingleHolder(identifier, holderAtIds);

      return holderAtId && this.#store.get(holderAtId);
    }

    const atId = this.#store.has(identifier) ? identifier : this.#identifierAliasMap.get(identifier);

    return atId && this.#store.get(atId);
  }

  /**
   * Query the node with either "@id" or "identifier" (alias) matching the passing argument.
   *
   * Inside `edit()`, changes made so far are visible (dirty read), and the node is writable. Throws if the identifier is
   * held by multiple nodes, either as "identifier" or as "@id" of one node and "identifier" of another.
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
    parse(getSortedPartsInitSchema, init);

    // TODO: Handle descending order, cheaply.
    return this.#queryEntryByIdentifier(identifier)?.sortedPartIds?.values() ?? EMPTY_ITERATOR;
  }
}

/** Returns the only holder of the identifier, throws if held by multiple nodes, the earliest holder is reported as the existing one. */
function getSingleHolder(
  identifier: NodeIdentifier,
  holderAtIds: ReadonlySet<NodeIdentifier>
): NodeIdentifier | undefined {
  if (holderAtIds.size > 1) {
    const [existingHolderAtId, otherHolderAtId] = holderAtIds;

    if (existingHolderAtId === identifier) {
      throw new Error(`"identifier" of "${identifier}" is already used as "@id" by another node`);
    } else if (otherHolderAtId === identifier) {
      throw new Error(`"@id" of "${identifier}" is already used as "identifier" by node "${existingHolderAtId}"`);
    }

    throw new Error(`"identifier" of "${identifier}" is already used by node "${existingHolderAtId}"`);
  }

  const [holderAtId] = holderAtIds;

  return holderAtId;
}

const getSortedPartsInitSchema = object({
  ascending: optional(boolean(), true),
  by: literal('temporal')
});

type GetSortedPartsInit = InferOutput<typeof getSortedPartsInitSchema>;

export { Graph, type GraphController, type GraphTransaction, type GraphUnderlyingSource };
