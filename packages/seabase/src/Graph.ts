import { createUndoableMap, Symbol as UndoableSymbol } from '@compulim/undoability';
import { boolean, literal, object, optional, parse, type InferOutput } from 'valibot';
import { getOrCreatePartSet, Node, update, type NodeChanges, type PartKey } from './Node.ts';
import { addIdentifier, deleteIdentifier } from './NodeIdentifierSet.ts';
import { EMPTY_ITERATOR, EMPTY_SET } from './noOp.ts';
import { nodeSchema, type NodeInit } from './schema/Node.ts';
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier.ts';
import allIdenitifers from './schema/private/allIdentifiers.ts';

type GraphTransaction = {
  delete(identifier: NodeIdentifier): boolean;
  upsert(identifier: NodeIdentifier, updater: Updater): void;
};

/**
 * Updates the node in-place and returns it, or returns a plain object to replace the whole node.
 *
 * The node can only be modified inside the updater.
 */
type Updater = (node: Node | undefined) => Node | NodeInit;

type GraphController = {
  edit(transactor: (transaction: GraphTransaction) => void): Set<NodeIdentifier>;
};

type GraphUnderlyingSource = {
  start(controller: GraphController): void;
};

type GraphEntry = {
  readonly node: Node;
  // Pre-sorted child IDs. Do insertion sort when a new child is being owned and sort by its "temporal" property.
  // TODO: Consider using a jump list for quick searching. If jump list is desirable, then build an OM for that.
  sortedPartIds?: readonly NodeIdentifier[] | undefined;
};

type TransactionState = {
  readonly affectedNodeIdentifiers: Set<NodeIdentifier>;
  /** Nodes modified during this transaction, they will be checkpointed on success or restored on failure. */
  readonly nodesToCheckpoint: Set<Node>;
};

const PART_KEYS = Object.freeze(['hasPart', 'isPartOf'] as const);

/** Standard properties of the node, other properties are custom properties. */
const STANDARD_KEYS: ReadonlySet<string> = Object.freeze(
  new Set(['@context', '@id', '@type', 'identifier', 'hasPart', 'isPartOf', 'temporal'])
);

const INVERSE_PART_KEY = Object.freeze({ [PART_KEYS[0]]: PART_KEYS[1], [PART_KEYS[1]]: PART_KEYS[0] } as const);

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
          nodesToCheckpoint: new Set()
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

  #upsert(state: TransactionState, identifier: NodeIdentifier, updater: Updater): void {
    identifier = parse(nodeIdentifierSchema, identifier);

    const { affectedNodeIdentifiers, nodesToCheckpoint } = state;
    const entry = this.#queryEntryByIdentifier(identifier);
    let node: Node;
    let changes: NodeChanges;

    // Snapshot before calling updater, as updater may modify the existing node in-place.
    const prevAliases: readonly NodeIdentifier[] = Array.from(entry?.node.identifier ?? []);

    if (entry) {
      ({ node } = entry);

      // Updater may modify the existing node in-place, it must be restored if anything failed.
      nodesToCheckpoint.add(node);

      changes = update(node, () => {
        const result = updater(node);

        if (result !== node) {
          // Userland returned another object (e.g. spread of the node), copy it into the existing node.
          const init = this.#parseNodeInit(result);

          // Update: "@id" is permanent.
          if (init['@id'] !== node['@id']) {
            throw new Error(`Updater must not change "@id" from "${node['@id']}" to "${init['@id']}"`);
          }

          this.#assignNode(node, init);
        }
      });

      // Updater may modify the existing node in-place, constraints which cannot be checked on write are checked here.
      // Inserted node is copied from a validated object, it does not need to be checked.
      this.#assertNodeValid(node);
    } else {
      const init = this.#parseNodeInit(updater(undefined));
      const atId = init['@id'];

      // Insert: the queried identifier must be either "@id" or one of the "identifier" of the new node.
      if (atId !== identifier && !init.identifier?.has(identifier)) {
        throw new Error(`Inserted node must have "${identifier}" in either "@id" or "identifier"`);
      }

      if (this.#state.has(atId)) {
        throw new Error(`"@id" of "${atId}" is already used by another node`);
      }

      // Copy userland node into our node, so userland cannot modify it without upsert.
      node = new Node(atId);
      changes = update(node, () => this.#assignNode(node, init));
    }

    const atId = node['@id'];

    // Fail-fast: nodes referenced by "hasPart"/"isPartOf" must already exist, so the graph is always consistent.
    // Only added references are checked, existing references were checked when they were added.
    this.#assertPartsExist(atId, 'hasPart', changes.hasPart.added);
    this.#assertPartsExist(atId, 'isPartOf', changes.isPartOf.added);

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

    if (!entry) {
      this.#state.set(atId, { node });

      // Changes made while inserting must be checkpointed too.
      nodesToCheckpoint.add(node);
    }

    // Auto-inverse: if this node added/removed a child, the child should add/remove this node as a parent, and vice versa.
    for (const key of PART_KEYS) {
      for (const partId of changes[key].removed) {
        this.#unlinkPart(state, atId, key, partId);
      }
    }

    for (const key of PART_KEYS) {
      for (const partId of changes[key].added) {
        this.#linkPart(state, atId, key, partId);
      }
    }
  }

  /** Throws if the node violates constraints which the node cannot check on write. */
  #assertNodeValid(node: Node): void {
    if (!node['@type'].size) {
      throw new Error(`"@type" of node "${node['@id']}" must have at least 1 value`);
    }

    // Array methods could leave holes temporarily (e.g. `splice()`), so holes are checked after the updater returned.
    for (const key of Object.keys(node)) {
      if (!STANDARD_KEYS.has(key)) {
        const values = node[key] as readonly unknown[];

        for (let index = 0, { length } = values; index < length; index++) {
          if (!Object.hasOwn(values, index)) {
            throw new TypeError(`Custom property "${key}" of node "${node['@id']}" must not contain holes`);
          }
        }
      }
    }
  }

  /** Validates the object returned from the updater. */
  #parseNodeInit(result: unknown): NodeInit {
    if (typeof result !== 'object' || result === null) {
      throw new TypeError('Updater must return a node');
    }

    // Empty "hasPart"/"isPartOf" means absent, e.g. `{ ...node, hasPart: new Set() }` clears relationships.
    // Copy before removing them, so the object returned by userland is not modified.
    for (const key of PART_KEYS) {
      const value: unknown = (result as Record<string, unknown>)[key];

      if (value instanceof Set && !value.size) {
        const { [key]: _, ...rest } = result as Record<string, unknown>;

        result = rest;
      }
    }

    return parse(nodeSchema, result);
  }

  /** Copies all properties of the validated object into the unlocked node, properties absent in the object are removed. */
  #assignNode(node: Node, init: NodeInit): void {
    // Copy part sets before assigning, they could be our own part sets swapped by userland, e.g. `{ hasPart: node.isPartOf }`.
    // Only read our part sets when the init has them.
    const hasPart = init.hasPart && (init.hasPart === node.hasPart ? init.hasPart : new Set(init.hasPart));
    const isPartOf = init.isPartOf && (init.isPartOf === node.isPartOf ? init.isPartOf : new Set(init.isPartOf));

    node['@type'] = init['@type'];
    node.identifier = init.identifier;
    node.hasPart = hasPart;
    node.isPartOf = isPartOf;
    node.temporal = init.temporal;

    for (const key of Object.keys(node)) {
      Object.hasOwn(init, key) || STANDARD_KEYS.has(key) || delete node[key];
    }

    for (const [key, value] of Object.entries(init)) {
      STANDARD_KEYS.has(key) || (node[key] = value);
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
    if (partEntry && addIdentifier(getOrCreatePartSet(partEntry.node, INVERSE_PART_KEY[key]), ownerAtId)) {
      state.nodesToCheckpoint.add(partEntry.node);
      this.#markAffected(state, partEntry.node);
    }
  }

  /** "@id" was removed from the part set of the owner node, remove owner "@id" from the inverse part set of the referenced node. */
  #unlinkPart(state: TransactionState, ownerAtId: NodeIdentifier, key: PartKey, partId: NodeIdentifier): void {
    const partEntry = this.#queryEntryByAtId(partId);

    if (partEntry && deleteIdentifier(getOrCreatePartSet(partEntry.node, INVERSE_PART_KEY[key]), ownerAtId)) {
      state.nodesToCheckpoint.add(partEntry.node);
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
