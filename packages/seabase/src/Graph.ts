import {
  createUndoable,
  createUndoableMap,
  createUndoableSet,
  Symbol as UndoableSymbol,
  type Undoable,
  type UndoableSet
} from '@compulim/undoability';
import { boolean, literal, object, optional, parse, type InferOutput } from 'valibot';
import { nodeSchema, type Node } from './schema/Node.ts';
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier.ts';
import { type NodeReference } from './schema/NodeReference.ts';
import { EMPTY_ITERATOR } from './noOp.ts';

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

/** Relationship properties, "hasPart" links a parent to its children, "isPartOf" links a child to its parents. */
type PartKey = 'hasPart' | 'isPartOf';

/** Inverse links of a node which does not exist yet, they will be merged into the node when it is inserted. */
type PendingLinks = { readonly [K in PartKey]: Set<NodeIdentifier> };

type TransactionContext = {
  readonly affectedNodeIdentifiers: Set<NodeIdentifier>;
  /** Nodes modified during the transaction, they will be checkpointed on success or restored on failure. */
  readonly nodesToCheckpoint: Set<Undoable<Node>>;
  /** Pending inverse links keyed by "@id" of nodes which do not exist yet, all of them must be resolved before commit. */
  readonly pendingLinks: Map<NodeIdentifier, PendingLinks>;
  /** Relationship sets modified during the transaction, they will be checkpointed on success or restored on failure. */
  readonly setsToCheckpoint: Set<UndoableSet<NodeReference>>;
};

const INVERSE_PART_KEY: Readonly<Record<PartKey, PartKey>> = Object.freeze({
  hasPart: 'isPartOf',
  isPartOf: 'hasPart'
});
const PART_KEYS: readonly PartKey[] = Object.freeze(['hasPart', 'isPartOf']);

const EMPTY_PARTS: ReadonlySet<NodeReference> = Object.freeze(new Set<NodeReference>());

type PartsDiff = {
  readonly added: Iterable<NodeReference>;
  readonly removed: Iterable<NodeReference>;
};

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
        const context: TransactionContext = {
          affectedNodeIdentifiers: new Set(),
          nodesToCheckpoint: new Set(),
          pendingLinks: new Map(),
          setsToCheckpoint: new Set()
        };

        const { affectedNodeIdentifiers, nodesToCheckpoint, pendingLinks, setsToCheckpoint } = context;

        // A failed upsert() or delete() may leave the graph partially modified (e.g. updater modified the node in-place
        // before validation failed), the transaction must not be committed even if the transactor caught the error.
        let failure: { readonly error: unknown } | undefined;

        function guard<T extends unknown[], R>(fn: (...args: T) => R): (...args: T) => R {
          return (...args) => {
            try {
              return fn(...args);
            } catch (error) {
              failure ??= { error };

              throw error;
            }
          };
        }

        try {
          transactor({
            delete: guard(identifier => {
              identifier = parse(nodeIdentifierSchema, identifier);

              const entry = this.#queryEntryByIdentifier(identifier);

              if (!entry) {
                return false;
              }

              const atId = entry.node['@id'];

              affectedNodeIdentifiers.add(atId);

              for (const alias of entry.node.identifier ?? []) {
                affectedNodeIdentifiers.add(alias);
                this.#identifierAliasMap.delete(alias);
              }

              // Unlink from all parents and children, so no nodes will be referencing the deleted node.
              for (const key of PART_KEYS) {
                for (const part of entry.node[key] ?? []) {
                  this.#unlink(context, atId, key, part['@id']);
                }
              }

              this.#state.delete(atId);

              return true;
            }),
            upsert: guard((identifier: NodeIdentifier, updater: (node: Node | undefined) => Node): void => {
              identifier = parse(nodeIdentifierSchema, identifier);

              const entry = this.#queryEntryByIdentifier(identifier);

              // Updater may modify the existing undoable node in-place, it must be restored if anything failed.
              entry && nodesToCheckpoint.add(entry.node);

              // Snapshot before calling updater, as updater may modify the existing node in-place.
              const prevAtId = entry?.node['@id'];
              const prevAliases: readonly NodeIdentifier[] = Array.from(entry?.node.identifier ?? []);

              // Relationship sets are always undoable sets owned by the graph, updater may modify them in-place.
              const prevPartSets = {
                hasPart: entry?.node.hasPart as UndoableSet<NodeReference> | undefined,
                isPartOf: entry?.node.isPartOf as UndoableSet<NodeReference> | undefined
              } satisfies Record<PartKey, unknown>;

              prevPartSets.hasPart && setsToCheckpoint.add(prevPartSets.hasPart);
              prevPartSets.isPartOf && setsToCheckpoint.add(prevPartSets.isPartOf);

              // Shallow copies of interned blank nodes, copying a native set is much cheaper than mapping into "@id".
              const prevParts = {
                hasPart: prevPartSets.hasPart && new Set(prevPartSets.hasPart),
                isPartOf: prevPartSets.isPartOf && new Set(prevPartSets.isPartOf)
              } satisfies Record<PartKey, unknown>;

              const node = updater(entry?.node);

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

              const nextAliases: ReadonlySet<NodeIdentifier> = node.identifier ?? new Set();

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

              let undoableNode: Undoable<Node>;

              if (entry) {
                // Update the existing undoable node in-place, so changes can be checkpointed or restored.
                undoableNode = entry.node;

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
                undoableNode = createUndoable(node);

                // Relationship sets of the new node will be replaced by undoable sets, it must be checkpointed.
                nodesToCheckpoint.add(undoableNode);

                this.#state.set(atId, { node: undoableNode });
              }

              // Inverse links pointing to this node before it is inserted, userland cannot see them, so they are merged.
              const pending = pendingLinks.get(atId);

              pending && pendingLinks.delete(atId);

              // Auto-inverse "hasPart" and "isPartOf" by diffing against the dirty state before the updater is called.
              for (const key of PART_KEYS) {
                const { added, removed } = this.#normalizeParts(
                  context,
                  undoableNode,
                  key,
                  prevPartSets[key],
                  prevParts[key] ?? EMPTY_PARTS,
                  pending?.[key]
                );

                for (const part of added) {
                  this.#link(context, atId, key, part['@id']);
                }

                for (const part of removed) {
                  this.#unlink(context, atId, key, part['@id']);
                }
              }
            })
          });

          if (failure) {
            throw failure.error;
          }

          // Linked nodes must exist when committing. Only nodes linked in this transaction but not inserted are pending,
          // so this check is proportional to the changes and not the size of the graph.
          for (const [atId, { hasPart, isPartOf }] of pendingLinks) {
            const [referrerId] = hasPart.size ? hasPart : isPartOf;
            const referrerKey = hasPart.size ? 'isPartOf' : 'hasPart';

            throw new Error(`Node "${atId}" referenced in "${referrerKey}" of node "${referrerId}" does not exist`);
          }
        } catch (error) {
          for (const node of nodesToCheckpoint) {
            node[UndoableSymbol.restore]();
          }

          for (const set of setsToCheckpoint) {
            set[UndoableSymbol.restore]();
          }

          this.#identifierAliasMap[UndoableSymbol.restore]();
          this.#state[UndoableSymbol.restore]();

          throw error;
        }

        // Nothing failed, checkpoint all affected nodes and data structure.
        for (const node of nodesToCheckpoint) {
          node[UndoableSymbol.checkpoint]();
        }

        for (const set of setsToCheckpoint) {
          set[UndoableSymbol.checkpoint]();
        }

        this.#identifierAliasMap[UndoableSymbol.checkpoint]();
        this.#state[UndoableSymbol.checkpoint]();

        // Affected node identifiers include identifiers that are being obsoleted in the latest checkpoint, we cannot simply derive it from `nodesToCheckpoint`.
        this.dispatchEvent(new GraphChangeEvent('change', { affectedNodeIdentifiers }));

        return Object.freeze(affectedNodeIdentifiers);
      }
    });
  }

  /**
   * Interned blank nodes (node references) keyed by "@id".
   *
   * Relationship sets only contain interned blank nodes, so a blank node can be found in a set by identity in O(1).
   */
  #blankNodes = new Map<NodeIdentifier, NodeReference>();
  /** Maps "identifier" (alias) to "@id". */
  #identifierAliasMap = createUndoableMap<NodeIdentifier, NodeIdentifier>();
  /** Maps "@id" to graph entry. */
  #state = createUndoableMap<NodeIdentifier, GraphEntry>();

  #getBlankNode(atId: NodeIdentifier): NodeReference {
    let blankNode = this.#blankNodes.get(atId);

    if (!blankNode) {
      blankNode = Object.freeze({ '@id': atId });
      this.#blankNodes.set(atId, blankNode);
    }

    return blankNode;
  }

  /** Marks the node as modified by auto-inversing, so it will be checkpointed or restored, and reported as affected. */
  #touch({ affectedNodeIdentifiers, nodesToCheckpoint }: TransactionContext, node: Undoable<Node>): void {
    if (nodesToCheckpoint.has(node)) {
      return;
    }

    nodesToCheckpoint.add(node);
    affectedNodeIdentifiers.add(node['@id']);

    for (const alias of node.identifier ?? []) {
      affectedNodeIdentifiers.add(alias);
    }
  }

  /**
   * Makes sure the relationship property of the node is an undoable set owned by the graph and only contains interned
   * blank nodes, also merges `extraIds` into it.
   *
   * As blank nodes are interned, comparing by identity is the same as comparing by "@id".
   *
   * @returns Interned blank nodes added to or removed from the relationship property since `prevParts`
   */
  #normalizeParts(
    context: TransactionContext,
    node: Undoable<Node>,
    key: PartKey,
    ownedSet: UndoableSet<NodeReference> | undefined,
    prevParts: ReadonlySet<NodeReference>,
    extraIds: ReadonlySet<NodeIdentifier> | undefined
  ): PartsDiff {
    const parts = node[key];
    let nextParts: ReadonlySet<NodeReference>;

    if (parts && parts === ownedSet) {
      // The set we own is modified in-place or untouched, only newly added blank nodes could be non-interned.
      for (const part of parts.difference(prevParts)) {
        const blankNode = this.#getBlankNode(part['@id']);

        if (part !== blankNode) {
          parts.delete(part);
          parts.add(blankNode);
        }
      }

      for (const id of extraIds ?? []) {
        parts.add(this.#getBlankNode(id));
      }

      nextParts = parts;
    } else if (parts || extraIds?.size) {
      // Userland replaced the set (e.g. spread cloned), copy it into a new undoable set we own.
      const blankNodes = new Set<NodeReference>();

      for (const part of parts ?? []) {
        blankNodes.add(this.#getBlankNode(part['@id']));
      }

      for (const id of extraIds ?? []) {
        blankNodes.add(this.#getBlankNode(id));
      }

      const set = createUndoableSet(blankNodes);

      context.setsToCheckpoint.add(set);
      node[key] = set;
      nextParts = set;
    } else {
      // Schema requires the relationship property to be either absent or not empty.
      return { added: EMPTY_PARTS, removed: prevParts };
    }

    return {
      added: prevParts.size ? nextParts.difference(prevParts) : nextParts,
      removed: prevParts.size ? prevParts.difference(nextParts) : EMPTY_PARTS
    };
  }

  /** Node `fromAtId` is now linking to node `toAtId` via `key`, link the inverse from node `toAtId` to node `fromAtId`. */
  #link(context: TransactionContext, fromAtId: NodeIdentifier, key: PartKey, toAtId: NodeIdentifier): void {
    const inverseKey = INVERSE_PART_KEY[key];
    const entry = this.#queryEntryByAtId(toAtId);

    if (!entry) {
      // The node does not exist yet, it must be inserted before commit.
      let pending = context.pendingLinks.get(toAtId);

      pending || context.pendingLinks.set(toAtId, (pending = { hasPart: new Set(), isPartOf: new Set() }));
      pending[inverseKey].add(fromAtId);

      return;
    }

    const { node } = entry;
    const blankNode = this.#getBlankNode(fromAtId);
    const parts = node[inverseKey] as UndoableSet<NodeReference> | undefined;

    if (parts?.has(blankNode)) {
      return;
    }

    this.#touch(context, node);

    if (parts) {
      context.setsToCheckpoint.add(parts);
      parts.add(blankNode);
    } else {
      const set = createUndoableSet([blankNode]);

      context.setsToCheckpoint.add(set);
      node[inverseKey] = set;
    }
  }

  /** Node `fromAtId` is no longer linking to node `toAtId` via `key`, unlink the inverse from node `toAtId` to node `fromAtId`. */
  #unlink(context: TransactionContext, fromAtId: NodeIdentifier, key: PartKey, toAtId: NodeIdentifier): void {
    const inverseKey = INVERSE_PART_KEY[key];
    const entry = this.#queryEntryByAtId(toAtId);

    if (!entry) {
      const pending = context.pendingLinks.get(toAtId);

      if (pending) {
        pending[inverseKey].delete(fromAtId);
        pending.hasPart.size || pending.isPartOf.size || context.pendingLinks.delete(toAtId);
      }

      return;
    }

    const { node } = entry;
    const blankNode = this.#getBlankNode(fromAtId);
    const parts = node[inverseKey] as UndoableSet<NodeReference> | undefined;

    if (!parts?.has(blankNode)) {
      return;
    }

    this.#touch(context, node);

    if (parts.size === 1) {
      // Schema requires the relationship property to be either absent or not empty.
      delete node[inverseKey];
    } else {
      context.setsToCheckpoint.add(parts);
      parts.delete(blankNode);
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
