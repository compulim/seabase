import { createUndoable, createUndoableMap, Symbol as UndoableSymbol, type Undoable } from '@compulim/undoability';
import { boolean, literal, object, optional, parse, type InferOutput } from 'valibot';
import { nodeSchema, type Node } from './schema/Node.ts';
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier.ts';
import { EMPTY_ITERATOR } from './noOp.ts';
import {
  addIdentifier,
  deleteIdentifier,
  hasIdentifier,
  identifiersOf,
  PartSet,
  trackChanges,
  type PartSetChanges
} from './PartSet.ts';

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
  readonly setsToCheckpoint: Set<PartSet>;
};

const INVERSE_PART_KEY: Readonly<Record<PartKey, PartKey>> = Object.freeze({
  hasPart: 'isPartOf',
  isPartOf: 'hasPart'
});
const PART_KEYS = Object.freeze(['hasPart', 'isPartOf'] as const);

const EMPTY_IDENTIFIERS: ReadonlySet<NodeIdentifier> = Object.freeze(new Set<NodeIdentifier>());
type PartsDiff = {
  readonly added: Iterable<NodeIdentifier>;
  readonly removed: Iterable<NodeIdentifier>;
};

type GraphChangeEventInit = {
  readonly affectedNodeIdentifiers: ReadonlySet<NodeIdentifier>;
};

/** Folds net changes of `source` (made after `target`) into `target`. */
function mergeChanges(target: PartSetChanges, source: PartSetChanges): void {
  for (const identifier of source.added) {
    target.deleted.delete(identifier) || target.added.add(identifier);
  }

  for (const identifier of source.deleted) {
    target.added.delete(identifier) || target.deleted.add(identifier);
  }
}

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
                const parts = entry.node[key] as PartSet | undefined;

                for (const id of parts ? identifiersOf(parts) : EMPTY_IDENTIFIERS) {
                  this.#unlink(context, atId, key, id);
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
              const prevAliases: ReadonlySet<NodeIdentifier> = new Set(entry?.node.identifier);

              // Relationship sets are always part sets owned by the graph, updater may modify them in-place.
              const prevPartSets = {
                hasPart: entry?.node.hasPart as PartSet | undefined,
                isPartOf: entry?.node.isPartOf as PartSet | undefined
              } satisfies Record<PartKey, unknown>;

              // Instead of snapshotting the relationship sets (O(N)), owned sets track changes made by the updater (O(changes)).
              const changes = {
                hasPart: prevPartSets.hasPart && { added: new Set(), deleted: new Set() },
                isPartOf: prevPartSets.isPartOf && { added: new Set(), deleted: new Set() }
              } satisfies Record<PartKey, PartSetChanges | undefined>;

              prevPartSets.hasPart && setsToCheckpoint.add(prevPartSets.hasPart);
              prevPartSets.isPartOf && setsToCheckpoint.add(prevPartSets.isPartOf);

              // Updater may call upsert() on the same node recursively, the outer tracker must be restored.
              const outerChanges = {
                hasPart: prevPartSets.hasPart && trackChanges(prevPartSets.hasPart, changes.hasPart),
                isPartOf: prevPartSets.isPartOf && trackChanges(prevPartSets.isPartOf, changes.isPartOf)
              } satisfies Record<PartKey, PartSetChanges | undefined>;

              let node: Node;

              try {
                node = updater(entry?.node);
              } finally {
                prevPartSets.hasPart && trackChanges(prevPartSets.hasPart, outerChanges.hasPart);
                prevPartSets.isPartOf && trackChanges(prevPartSets.isPartOf, outerChanges.isPartOf);

                // Changes made in this (inner) upsert are also changes made by the updater of the outer upsert.
                outerChanges.hasPart && changes.hasPart && mergeChanges(outerChanges.hasPart, changes.hasPart);
                outerChanges.isPartOf && changes.isPartOf && mergeChanges(outerChanges.isPartOf, changes.isPartOf);
              }

              // Owned relationship sets which are modified in-place or untouched are validated incrementally on add() and
              // after the updater. Otherwise, userland replaced them (e.g. spread cloned), and they must be fully validated.
              const isOwned = {
                hasPart: !!node.hasPart && node.hasPart === prevPartSets.hasPart,
                isPartOf: !!node.isPartOf && node.isPartOf === prevPartSets.isPartOf
              } satisfies Record<PartKey, boolean>;

              // We are validating input, however, we are not using the result from parse because it could have rebuilt the object and throwing away private fields.
              if (isOwned.hasPart || isOwned.isPartOf) {
                parse(nodeSchema, {
                  ...node,
                  hasPart: isOwned.hasPart ? undefined : node.hasPart,
                  isPartOf: isOwned.isPartOf ? undefined : node.isPartOf
                });
              } else {
                parse(nodeSchema, node);
              }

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

              const nextAliases: ReadonlySet<NodeIdentifier> = node.identifier ?? EMPTY_IDENTIFIERS;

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
                  changes[key],
                  prevAliases,
                  pending?.[key]
                );

                for (const id of added) {
                  this.#link(context, atId, key, id);
                }

                for (const id of removed) {
                  this.#unlink(context, atId, key, id);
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

  /** Maps "identifier" (alias) to "@id". */
  #identifierAliasMap = createUndoableMap<NodeIdentifier, NodeIdentifier>();
  /** Maps "@id" to graph entry. */
  #state = createUndoableMap<NodeIdentifier, GraphEntry>();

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

  /** Validates and diffs an owned relationship set kept by the updater, only tracked changes are visited. */
  #normalizeOwnedParts(
    node: Undoable<Node>,
    key: PartKey,
    parts: PartSet,
    changes: PartSetChanges | undefined,
    prevAliases: ReadonlySet<NodeIdentifier>,
    extraIds: ReadonlySet<NodeIdentifier> | undefined
  ): PartsDiff {
    const atId = node['@id'];
    const aliases = node.identifier;
    // Tracked changes are net changes: added were not in the set before the updater, deleted were.
    const added: NodeIdentifier[] = changes ? Array.from(changes.added) : [];

    // Values are validated as node references on add(), only need to check if they are referencing itself.
    for (const id of added) {
      if (id === atId || aliases?.has(id)) {
        throw new Error(`"${key}" property must not contains "@id" or "identifier" of this node`);
      }
    }

    // New aliases must not be referenced by the relationship property.
    for (const alias of aliases ?? EMPTY_IDENTIFIERS) {
      if (!prevAliases.has(alias) && hasIdentifier(parts, alias)) {
        throw new Error(`"${key}" property must not contains "@id" or "identifier" of this node`);
      }
    }

    for (const id of extraIds ?? EMPTY_IDENTIFIERS) {
      addIdentifier(parts, id) && added.push(id);
    }

    // Schema requires the relationship property to be either absent or not empty.
    if (!parts.size) {
      throw new Error(`"${key}" property must not be empty, delete the property instead`);
    }

    return { added, removed: changes?.deleted ?? EMPTY_IDENTIFIERS };
  }

  /**
   * Makes sure the relationship property of the node is a part set owned by the graph, also merges `extraIds` into it.
   *
   * If the owned set is kept (modified in-place or untouched), only changes tracked during the updater are validated and
   * diffed, which is proportional to the number of changes and not the size of the set. Otherwise, the set is replaced
   * by userland and is copied into a new owned set.
   *
   * @returns "@id" added to or removed from the relationship property since before the updater
   */
  #normalizeParts(
    context: TransactionContext,
    node: Undoable<Node>,
    key: PartKey,
    ownedSet: PartSet | undefined,
    changes: PartSetChanges | undefined,
    prevAliases: ReadonlySet<NodeIdentifier>,
    extraIds: ReadonlySet<NodeIdentifier> | undefined
  ): PartsDiff {
    const parts = node[key];

    if (parts && parts === ownedSet) {
      return this.#normalizeOwnedParts(node, key, ownedSet, changes, prevAliases, extraIds);
    }

    // Content of the owned set before the updater is current content minus added plus deleted.
    let prevIds: ReadonlySet<NodeIdentifier> = EMPTY_IDENTIFIERS;

    if (ownedSet) {
      const set = new Set(identifiersOf(ownedSet));

      for (const id of changes?.added ?? EMPTY_IDENTIFIERS) {
        set.delete(id);
      }

      for (const id of changes?.deleted ?? EMPTY_IDENTIFIERS) {
        set.add(id);
      }

      prevIds = set;
    }

    if (!parts && !extraIds?.size) {
      return { added: EMPTY_IDENTIFIERS, removed: prevIds };
    }

    // Userland replaced the set (e.g. spread cloned) and it is fully validated, copy it into a new part set we own.
    const nextIds = new Set<NodeIdentifier>();

    for (const part of parts ?? []) {
      nextIds.add(part['@id']);
    }

    for (const id of extraIds ?? EMPTY_IDENTIFIERS) {
      nextIds.add(id);
    }

    const nextParts = new PartSet(nextIds);

    context.setsToCheckpoint.add(nextParts);
    node[key] = nextParts;

    return {
      added: prevIds.size ? nextIds.difference(prevIds) : nextIds,
      removed: prevIds.size ? prevIds.difference(nextIds) : EMPTY_IDENTIFIERS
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
    const parts = node[inverseKey] as PartSet | undefined;

    if (parts && hasIdentifier(parts, fromAtId)) {
      // Already linked, do nothing.
      return;
    }

    // Mark the node as touched, need to checkpoint and add to affected node list later.
    this.#touch(context, node);

    if (parts) {
      context.setsToCheckpoint.add(parts);
      addIdentifier(parts, fromAtId);
    } else {
      const set = new PartSet([fromAtId]);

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
    const parts = node[inverseKey] as PartSet | undefined;

    if (!parts || !hasIdentifier(parts, fromAtId)) {
      return;
    }

    this.#touch(context, node);

    if (parts.size === 1) {
      // Schema requires the relationship property to be either absent or not empty.
      delete node[inverseKey];
    } else {
      context.setsToCheckpoint.add(parts);
      deleteIdentifier(parts, fromAtId);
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
