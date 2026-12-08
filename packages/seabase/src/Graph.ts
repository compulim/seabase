import { createUndoableMap, Symbol as UndoableSymbol } from '@compulim/undoability';
import { boolean, literal, object, optional, parse, type InferOutput } from 'valibot';
import { addPart, assign, deletePart, Node, update, type NodeCommit, type PartKey } from './Node.ts';
import { EMPTY_ITERATOR } from './noOp.ts';
import { type NodeInit } from './schema/Node.ts';
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier.ts';
import allIdenitifers from './schema/private/allIdentifiers.ts';

type GraphTransaction = {
  delete(identifier: NodeIdentifier): boolean;
  upsert(identifier: NodeIdentifier, updater: (node: Node | undefined) => Node | NodeInit): void;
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
  readonly node: Node;
  // Pre-sorted child IDs. Do insertion sort when a new child is being owned and sort by its "temporal" property.
  // TODO: Consider using a jump list for quick searching. If jump list is desirable, then build an OM for that.
  sortedPartIds?: readonly NodeIdentifier[] | undefined;
};

type TransactionState = {
  readonly affectedNodeIdentifiers: Set<NodeIdentifier>;
  /** Commit functions of nodes modified during this transaction, they will be checkpointed on success or restored on failure. */
  readonly nodesToCommit: Set<NodeCommit>;
};

const PART_KEYS = Object.freeze(['hasPart', 'isPartOf'] as const);

const INVERSE_PART_KEY = Object.freeze({ [PART_KEYS[0]]: PART_KEYS[1], [PART_KEYS[1]]: PART_KEYS[0] } as const);

function assertNodeInit(value: unknown): asserts value is NodeInit {
  if (typeof value !== 'object' || value === null) {
    throw new TypeError('Updater must return a node');
  }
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
          nodesToCommit: new Set()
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
          for (const commit of state.nodesToCommit) {
            commit('restore');
          }

          this.#identifierAliasMap[UndoableSymbol.restore]();
          this.#state[UndoableSymbol.restore]();

          throw error;
        } finally {
          this.#editing = false;
        }

        // Nothing failed, checkpoint all affected nodes and data structure.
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

  #upsert(
    state: TransactionState,
    identifier: NodeIdentifier,
    updater: (node: Node | undefined) => Node | NodeInit
  ): void {
    identifier = parse(nodeIdentifierSchema, identifier);

    const { affectedNodeIdentifiers, nodesToCommit } = state;
    const entry = this.#queryEntryByIdentifier(identifier);
    let node: Node;
    let result: ReturnType<typeof update>;

    if (entry) {
      node = entry.node;

      const atId = node['@id'];

      // Updater may modify the existing node in-place, it must be restored if anything failed.
      nodesToCommit.add(entry.commit);

      result = update(node, () => {
        const nextNode = updater(node);

        if (nextNode !== node) {
          assertNodeInit(nextNode);

          // Update: "@id" is permanent.
          if (nextNode['@id'] !== atId) {
            throw new Error(`Updater must not change "@id" from "${atId}" to "${nextNode['@id']}"`);
          }

          // Userland spread cloned the existing node we passed to them, we need to copy it wholly.
          assign(node, nextNode);
        }
      });
    } else {
      const init = updater(undefined);

      assertNodeInit(init);

      if (this.#state.has(init['@id'])) {
        throw new Error(`"@id" of "${init['@id']}" is already used by another node`);
      }

      // Copy userland node into our node, so userland cannot modify it without upsert.
      node = new Node(init['@id']);
      result = update(node, () => assign(node, init));

      // Insert: the queried identifier must be either "@id" or one of the "identifier" of the new node.
      if (node['@id'] !== identifier && !node.identifier?.has(identifier)) {
        throw new Error(`Inserted node must have "${identifier}" in either "@id" or "identifier"`);
      }

      // New node must be checkpointed on success, otherwise, its initial values would be restored on next failure.
      nodesToCommit.add(result.commit);
    }

    const atId = node['@id'];
    const { changes } = result;

    // Fail-fast: nodes referenced by "hasPart"/"isPartOf" must already exist, so the graph is always consistent.
    // Only added references are checked, existing references were checked when they were added.
    this.#assertPartsExist(atId, 'hasPart', changes.hasPart.added);
    this.#assertPartsExist(atId, 'isPartOf', changes.isPartOf.added);

    // Both "@id" and "identifier" (aliases) must be unique across the whole graph.
    // - "identifier" can be updated by upsert, "@id" is permanent
    // - "@id" of this node must not be used as an alias by another node
    // - "identifier" of this node must not be used as "@id" or alias by another node
    // Only added aliases are checked, existing aliases were checked when they were added.
    const atIdAliasOf = this.#identifierAliasMap.get(atId);

    if (atIdAliasOf && atIdAliasOf !== atId) {
      throw new Error(`"@id" of "${atId}" is already used as "identifier" by node "${atIdAliasOf}"`);
    }

    for (const alias of changes.identifier.added) {
      if (this.#state.has(alias)) {
        throw new Error(`"identifier" of "${alias}" is already used as "@id" by another node`);
      }

      const aliasOf = this.#identifierAliasMap.get(alias);

      if (aliasOf && aliasOf !== atId) {
        throw new Error(`"identifier" of "${alias}" is already used by node "${aliasOf}"`);
      }
    }

    // The affected node list includes itself (both @id and "identifier", including removed ones).
    this.#markAffected(state, node);

    for (const alias of changes.identifier.removed) {
      affectedNodeIdentifiers.add(alias);
      this.#identifierAliasMap.delete(alias);
    }

    for (const alias of changes.identifier.added) {
      this.#identifierAliasMap.set(alias, atId);
    }

    entry || this.#state.set(atId, { commit: result.commit, node });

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
    if (partEntry && addPart(partEntry.node, INVERSE_PART_KEY[key], ownerAtId)) {
      state.nodesToCommit.add(partEntry.commit);
      this.#markAffected(state, partEntry.node);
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
