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
import { nodeReferenceSchema, type NodeReference } from './schema/NodeReference.ts';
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

/** Net changes made by userland to an owned relationship set while the updater is running. */
type PartSetChanges = {
  /** Values added, they could be non-interned blank nodes. */
  readonly added: Set<NodeReference>;
  /** Values deleted, they are always interned blank nodes as owned relationship sets only contain interned blank nodes. */
  readonly deleted: Set<NodeReference>;
};

type PartSetChangeLog = Map<UndoableSet<NodeReference>, PartSetChanges>;

const INVERSE_PART_KEY: Readonly<Record<PartKey, PartKey>> = Object.freeze({
  hasPart: 'isPartOf',
  isPartOf: 'hasPart'
});
const PART_KEYS: readonly PartKey[] = Object.freeze(['hasPart', 'isPartOf']);

const EMPTY_IDENTIFIERS: ReadonlySet<NodeIdentifier> = Object.freeze(new Set<NodeIdentifier>());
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
              const prevAliases: ReadonlySet<NodeIdentifier> = new Set(entry?.node.identifier);

              // Relationship sets are always undoable sets owned by the graph, updater may modify them in-place.
              const prevPartSets = {
                hasPart: entry?.node.hasPart as UndoableSet<NodeReference> | undefined,
                isPartOf: entry?.node.isPartOf as UndoableSet<NodeReference> | undefined
              } satisfies Record<PartKey, unknown>;

              // Instead of snapshotting the relationship sets (O(N)), owned sets log changes made by the updater (O(changes)).
              const changeLog: PartSetChangeLog = new Map();

              for (const key of PART_KEYS) {
                const set = prevPartSets[key];

                if (set) {
                  setsToCheckpoint.add(set);
                  changeLog.set(set, { added: new Set(), deleted: new Set() });
                }
              }

              // Updater may call upsert() recursively, change log of the outer upsert() must be kept.
              const outerChangeLog = this.#partSetChangeLog;
              let node: Node;

              this.#partSetChangeLog = changeLog;

              try {
                node = updater(entry?.node);
              } finally {
                this.#partSetChangeLog = outerChangeLog;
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
                const ownedSet = prevPartSets[key];
                const { added, removed } = this.#normalizeParts(
                  context,
                  undoableNode,
                  key,
                  ownedSet,
                  ownedSet && changeLog.get(ownedSet),
                  prevAliases,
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
  /** True when the graph is modifying relationship sets, changes made by the graph are not logged. */
  #isMutatingPartSet = false;
  /** Change log of owned relationship sets of the node being updated, only set while the updater is running. */
  #partSetChangeLog: PartSetChangeLog | undefined;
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

  /**
   * Creates an undoable relationship set owned by the graph.
   *
   * - `add()` throws immediately if the value is not a blank node (`{ "@id": string }`)
   * - Changes made by userland while the updater is running are logged, so they can be validated and diffed cheaply
   */
  #createPartSet(initial?: Iterable<NodeReference> | undefined): UndoableSet<NodeReference> {
    const set = createUndoableSet<NodeReference>(initial, {
      onAdd: value => {
        // Interned blank nodes are already validated.
        const blankNode = this.#blankNodes.get((value as NodeReference | null | undefined)?.['@id'] as NodeIdentifier);

        if (!blankNode || blankNode !== value) {
          parse(nodeReferenceSchema, value);
        }

        if (!this.#isMutatingPartSet) {
          const changes = this.#partSetChangeLog?.get(set);

          changes && (changes.deleted.delete(value) || changes.added.add(value));
        }
      },
      onDelete: value => {
        if (!this.#isMutatingPartSet) {
          const changes = this.#partSetChangeLog?.get(set);

          changes && (changes.added.delete(value) || changes.deleted.add(value));
        }
      }
    });

    return set;
  }

  /** Adds or deletes an interned blank node to/from a relationship set without logging it as a change made by userland. */
  #mutatePartSet(set: UndoableSet<NodeReference>, blankNode: NodeReference, shouldAdd: boolean): void {
    this.#isMutatingPartSet = true;

    try {
      shouldAdd ? set.add(blankNode) : set.delete(blankNode);
    } finally {
      this.#isMutatingPartSet = false;
    }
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

  /** Validates and diffs an owned relationship set kept by the updater, only logged changes are visited. */
  #normalizeOwnedParts(
    node: Undoable<Node>,
    key: PartKey,
    parts: UndoableSet<NodeReference>,
    changes: PartSetChanges | undefined,
    prevAliases: ReadonlySet<NodeIdentifier>,
    extraIds: ReadonlySet<NodeIdentifier> | undefined
  ): PartsDiff {
    const atId = node['@id'];
    const aliases = node.identifier;
    const added: NodeReference[] = [];
    const removed: NodeReference[] = [];

    if (changes && (changes.added.size || changes.deleted.size)) {
      // Whether the interned blank node was in the set before the updater, deleted values are always interned.
      const wasPresent = new Map<NodeReference, boolean>();

      for (const blankNode of changes.deleted) {
        wasPresent.set(blankNode, true);
      }

      for (const part of changes.added) {
        // Value is validated as a blank node on add().
        const partAtId = part['@id'];
        const blankNode = this.#getBlankNode(partAtId);

        if (partAtId === atId || aliases?.has(partAtId)) {
          throw new Error(`"${key}" property must not contains "@id" or "identifier" of this node`);
        }

        wasPresent.has(blankNode) || wasPresent.set(blankNode, !changes.added.has(blankNode) && parts.has(blankNode));

        if (part !== blankNode) {
          this.#mutatePartSet(parts, part, false);
          this.#mutatePartSet(parts, blankNode, true);
        }
      }

      for (const [blankNode, prev] of wasPresent) {
        const next = parts.has(blankNode);

        if (prev !== next) {
          (next ? added : removed).push(blankNode);
        }
      }
    }

    // New aliases must not be referenced by the relationship property.
    for (const alias of aliases ?? []) {
      if (!prevAliases.has(alias)) {
        const blankNode = this.#blankNodes.get(alias);

        if (blankNode && parts.has(blankNode)) {
          throw new Error(`"${key}" property must not contains "@id" or "identifier" of this node`);
        }
      }
    }

    for (const id of extraIds ?? []) {
      const blankNode = this.#getBlankNode(id);

      if (!parts.has(blankNode)) {
        this.#mutatePartSet(parts, blankNode, true);
        added.push(blankNode);
      }
    }

    // Schema requires the relationship property to be either absent or not empty.
    if (!parts.size) {
      throw new Error(`"${key}" property must not be empty, delete the property instead`);
    }

    return { added, removed };
  }

  /**
   * Makes sure the relationship property of the node is an undoable set owned by the graph and only contains interned
   * blank nodes, also merges `extraIds` into it.
   *
   * If the owned set is kept (modified in-place or untouched), only changes logged during the updater are validated and
   * diffed, which is proportional to the number of changes and not the size of the set. Otherwise, the set is replaced
   * by userland and is copied into a new owned set.
   *
   * As blank nodes are interned, comparing by identity is the same as comparing by "@id".
   *
   * @returns Interned blank nodes added to or removed from the relationship property since before the updater
   */
  #normalizeParts(
    context: TransactionContext,
    node: Undoable<Node>,
    key: PartKey,
    ownedSet: UndoableSet<NodeReference> | undefined,
    changes: PartSetChanges | undefined,
    prevAliases: ReadonlySet<NodeIdentifier>,
    extraIds: ReadonlySet<NodeIdentifier> | undefined
  ): PartsDiff {
    const parts = node[key];

    if (parts && parts === ownedSet) {
      return this.#normalizeOwnedParts(node, key, ownedSet, changes, prevAliases, extraIds);
    }

    // Content of the owned set before the updater is current content minus added plus deleted.
    let prevParts: ReadonlySet<NodeReference> = EMPTY_PARTS;

    if (ownedSet) {
      const set = new Set(ownedSet);

      for (const part of changes?.added ?? []) {
        set.delete(part);
      }

      for (const part of changes?.deleted ?? []) {
        set.add(part);
      }

      prevParts = set;
    }

    if (!parts && !extraIds?.size) {
      return { added: EMPTY_PARTS, removed: prevParts };
    }

    // Userland replaced the set (e.g. spread cloned) and it is fully validated, copy it into a new undoable set we own.
    const blankNodes = new Set<NodeReference>();

    for (const part of parts ?? []) {
      blankNodes.add(this.#getBlankNode(part['@id']));
    }

    for (const id of extraIds ?? []) {
      blankNodes.add(this.#getBlankNode(id));
    }

    const nextParts = this.#createPartSet(blankNodes);

    context.setsToCheckpoint.add(nextParts);
    node[key] = nextParts;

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
      this.#mutatePartSet(parts, blankNode, true);
    } else {
      const set = this.#createPartSet([blankNode]);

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
      this.#mutatePartSet(parts, blankNode, false);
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
