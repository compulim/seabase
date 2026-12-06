import { createUndoable, createUndoableMap, Symbol as UndoableSymbol, type Undoable } from '@compulim/undoability';
import { boolean, literal, object, optional, parse, type InferOutput } from 'valibot';
import { nodeShapeSchema, type Node } from './schema/Node.ts';
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier.ts';
import { nodeReferenceSchema } from './schema/NodeReference.ts';
import { EMPTY_ITERATOR } from './noOp.ts';
import {
  addIdentifier,
  deleteIdentifier,
  hasIdentifier,
  identifiersOf,
  PartSet,
  recordChanges,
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
  /**
   * Trusted relationship sets of the node, created lazily and never replaced, so they are checkpointed and restored here.
   *
   * The relationship property of the node is either absent (the set must be empty) or this set. If userland passes a
   * different set, it is copied into this set.
   */
  readonly parts: { [K in PartKey]?: PartSet };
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
  /**
   * Entries modified during the transaction, their nodes and relationship sets will be checkpointed on success or
   * restored on failure. Relationship sets are only modified via their own entry, which must be added here first.
   */
  readonly entriesToCheckpoint: Set<GraphEntry>;
  /** Pending inverse links keyed by "@id" of nodes which do not exist yet, all of them must be resolved before commit. */
  readonly pendingLinks: Map<NodeIdentifier, PendingLinks>;
};

const INVERSE_PART_KEY: Readonly<Record<PartKey, PartKey>> = Object.freeze({
  hasPart: 'isPartOf',
  isPartOf: 'hasPart'
});
const PART_KEYS = Object.freeze(['hasPart', 'isPartOf'] as const);

const EMPTY_IDENTIFIERS: ReadonlySet<NodeIdentifier> = Object.freeze(new Set<NodeIdentifier>());

type GraphChangeEventInit = {
  readonly affectedNodeIdentifiers: ReadonlySet<NodeIdentifier>;
};

/** Records `identifier` as added, an add after a delete cancels each other out. */
function recordAdded(changes: PartSetChanges, identifier: NodeIdentifier): void {
  changes.deleted.delete(identifier) || changes.added.add(identifier);
}

/** Records `identifier` as deleted, a delete after an add cancels each other out. */
function recordDeleted(changes: PartSetChanges, identifier: NodeIdentifier): void {
  changes.added.delete(identifier) || changes.deleted.add(identifier);
}

/** Validates and projects node references into "@id", an absent relationship property is an empty set. */
function parseIdentifiers(key: PartKey, parts: ReadonlySet<unknown> | undefined): Set<NodeIdentifier> {
  const identifiers = new Set<NodeIdentifier>();

  if (parts) {
    if (!parts.size) {
      // Schema requires the relationship property to be either absent or not empty.
      throw new Error(`"${key}" property must not be empty, delete the property instead`);
    }

    for (const part of parts) {
      identifiers.add(parse(nodeReferenceSchema, part)['@id']);
    }
  }

  return identifiers;
}

/**
 * Syncs the trusted set to the "@id" of the set replaced by userland, and merges the differences into `changes`, so
 * they are net changes since before the updater. If the trusted set does not exist yet, all "@id" are recorded as added.
 */
function syncReplacedParts(
  replacedIds: ReadonlySet<NodeIdentifier>,
  trustedParts: PartSet | undefined,
  changes: PartSetChanges
): void {
  if (trustedParts) {
    for (const id of identifiersOf(trustedParts)) {
      replacedIds.has(id) || (deleteIdentifier(trustedParts, id) && recordDeleted(changes, id));
    }
  }

  for (const id of replacedIds) {
    (!trustedParts || addIdentifier(trustedParts, id)) && recordAdded(changes, id);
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
        // Nested edit() (e.g. inside an updater) would commit changes of the outer transaction which may be rolled back.
        if (this.#editing) {
          throw new Error('edit() must not be called inside another edit()');
        }

        const context: TransactionContext = {
          affectedNodeIdentifiers: new Set(),
          entriesToCheckpoint: new Set(),
          pendingLinks: new Map()
        };

        const { affectedNodeIdentifiers, entriesToCheckpoint, pendingLinks } = context;

        // A failed upsert() or delete() may leave the graph partially modified (e.g. updater modified the node in-place
        // before validation failed), the transaction must not be committed even if the transactor caught the error.
        let failure: { readonly error: unknown } | undefined;

        // Updater must not call upsert() or delete(), otherwise, the node being updated could be modified behind its back.
        let updating = false;

        function assertNotUpdating(): void {
          if (updating) {
            throw new Error('upsert() and delete() must not be called inside an updater');
          }
        }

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

        this.#editing = true;

        try {
          transactor({
            delete: guard(identifier => {
              assertNotUpdating();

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
                const parts = entry.parts[key];

                for (const id of parts ? identifiersOf(parts) : EMPTY_IDENTIFIERS) {
                  this.#unlink(context, atId, key, id);
                }
              }

              this.#state.delete(atId);

              return true;
            }),
            upsert: guard((identifier: NodeIdentifier, updater: (node: Node | undefined) => Node): void => {
              assertNotUpdating();

              identifier = parse(nodeIdentifierSchema, identifier);

              const entry = this.#queryEntryByIdentifier(identifier);

              // Updater may modify the existing undoable node in-place, it must be restored if anything failed.
              entry && entriesToCheckpoint.add(entry);

              // Snapshot before calling updater, as updater may modify the existing node in-place.
              const prevAtId = entry?.node['@id'];
              const prevAliases: ReadonlySet<NodeIdentifier> = new Set(entry?.node.identifier);

              // Trusted relationship sets, updater may modify them in-place, even if they are detached from the node.
              const prevPartSets = {
                hasPart: entry?.parts.hasPart,
                isPartOf: entry?.parts.isPartOf
              } satisfies Record<PartKey, PartSet | undefined>;

              // Instead of snapshotting the relationship sets (O(N)), owned sets record changes made by the updater (O(changes)).
              const stopRecording = {
                hasPart: prevPartSets.hasPart && recordChanges(prevPartSets.hasPart),
                isPartOf: prevPartSets.isPartOf && recordChanges(prevPartSets.isPartOf)
              } satisfies Record<PartKey, (() => PartSetChanges) | undefined>;

              updating = true;

              let changes: Record<PartKey, PartSetChanges>;
              let node: Node;

              try {
                node = updater(entry?.node);
              } finally {
                updating = false;

                changes = {
                  hasPart: stopRecording.hasPart?.() ?? { added: new Set(), deleted: new Set() },
                  isPartOf: stopRecording.isPartOf?.() ?? { added: new Set(), deleted: new Set() }
                };
              }

              // We are validating input, however, we are not using the result from parse because it could have rebuilt the
              // object and throwing away private fields. Relationship sets are validated below, not by the schema.
              parse(nodeShapeSchema, node);

              // Owned relationship sets which are modified in-place or untouched are validated incrementally on add() and
              // after the updater. Otherwise, userland replaced them (e.g. spread cloned), they are fully validated, and the
              // trusted sets are synced to them with differences merged into changes.
              const isReplaced = {
                hasPart: !node.hasPart || node.hasPart !== prevPartSets.hasPart,
                isPartOf: !node.isPartOf || node.isPartOf !== prevPartSets.isPartOf
              } satisfies Record<PartKey, boolean>;

              // Userland may move an owned set to the other key (e.g. swapping them), snapshot both before syncing.
              const replacedIds = {
                hasPart: isReplaced.hasPart ? parseIdentifiers('hasPart', node.hasPart) : undefined,
                isPartOf: isReplaced.isPartOf ? parseIdentifiers('isPartOf', node.isPartOf) : undefined
              } satisfies Record<PartKey, ReadonlySet<NodeIdentifier> | undefined>;

              for (const key of PART_KEYS) {
                const ids = replacedIds[key];

                ids && syncReplacedParts(ids, prevPartSets[key], changes[key]);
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

              let targetEntry: GraphEntry;

              if (entry) {
                // Update the existing undoable node in-place, so changes can be checkpointed or restored.
                targetEntry = entry;

                const undoableNode = entry.node;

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
                targetEntry = { node: createUndoable(node), parts: {} };

                // Relationship sets of the new node will be replaced by trusted sets, it must be checkpointed.
                entriesToCheckpoint.add(targetEntry);

                this.#state.set(atId, targetEntry);
              }

              // Inverse links pointing to this node before it is inserted, userland cannot see them, so they are merged.
              const pending = pendingLinks.get(atId);

              pending && pendingLinks.delete(atId);

              // Auto-inverse "hasPart" and "isPartOf" by diffing against the dirty state before the updater is called.
              for (const key of PART_KEYS) {
                const { added, deleted } = this.#normalizeParts(
                  targetEntry,
                  key,
                  changes[key],
                  isReplaced[key],
                  prevAliases,
                  pending?.[key]
                );

                for (const id of added) {
                  this.#link(context, atId, key, id);
                }

                for (const id of deleted) {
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
          for (const { node, parts } of entriesToCheckpoint) {
            node[UndoableSymbol.restore]();
            parts.hasPart?.[UndoableSymbol.restore]();
            parts.isPartOf?.[UndoableSymbol.restore]();
          }

          this.#identifierAliasMap[UndoableSymbol.restore]();
          this.#state[UndoableSymbol.restore]();
          this.#editing = false;

          throw error;
        }

        // Nothing failed, checkpoint all affected nodes and data structure.
        for (const { node, parts } of entriesToCheckpoint) {
          node[UndoableSymbol.checkpoint]();
          parts.hasPart?.[UndoableSymbol.checkpoint]();
          parts.isPartOf?.[UndoableSymbol.checkpoint]();
        }

        this.#identifierAliasMap[UndoableSymbol.checkpoint]();
        this.#state[UndoableSymbol.checkpoint]();
        this.#editing = false;

        // Affected node identifiers include identifiers that are being obsoleted in the latest checkpoint, we cannot simply derive it from `entriesToCheckpoint`.
        this.dispatchEvent(new GraphChangeEvent('change', { affectedNodeIdentifiers }));

        return Object.freeze(affectedNodeIdentifiers);
      }
    });
  }

  /** `true` while a transaction is in progress. */
  #editing = false;
  /** Maps "identifier" (alias) to "@id". */
  #identifierAliasMap = createUndoableMap<NodeIdentifier, NodeIdentifier>();
  /** Maps "@id" to graph entry. */
  #state = createUndoableMap<NodeIdentifier, GraphEntry>();

  /** Marks the node as modified by auto-inversing, so it will be checkpointed or restored, and reported as affected. */
  #touch({ affectedNodeIdentifiers, entriesToCheckpoint }: TransactionContext, entry: GraphEntry): void {
    if (entriesToCheckpoint.has(entry)) {
      return;
    }

    const { node } = entry;

    entriesToCheckpoint.add(entry);
    affectedNodeIdentifiers.add(node['@id']);

    for (const alias of node.identifier ?? []) {
      affectedNodeIdentifiers.add(alias);
    }
  }

  /**
   * Makes sure the relationship property of the node is the trusted set of the entry, also merges `extraIds` into it.
   *
   * Changes made by userland (either in-place or by replacing the set) are already applied to the trusted set, so
   * validating them is proportional to the number of changes and not the size of the set.
   *
   * @param isReplaced `true` if userland replaced or removed the set, otherwise, the trusted set is kept
   * @returns Net changes of "@id" in the relationship property since before the updater
   */
  #normalizeParts(
    entry: GraphEntry,
    key: PartKey,
    changes: PartSetChanges,
    isReplaced: boolean,
    prevAliases: ReadonlySet<NodeIdentifier>,
    extraIds: ReadonlySet<NodeIdentifier> | undefined
  ): PartSetChanges {
    const { node } = entry;
    let parts = entry.parts[key];

    if (!parts) {
      if (!changes.added.size && !extraIds?.size) {
        return changes;
      }

      // Changes are already applied to the existing trusted set, otherwise, create it with the changes.
      parts = entry.parts[key] = new PartSet(changes.added);
    }

    for (const id of extraIds ?? EMPTY_IDENTIFIERS) {
      addIdentifier(parts, id) && recordAdded(changes, id);
    }

    const atId = node['@id'];
    const aliases = node.identifier;

    // Values are validated as node references on add(), only need to check if new values are referencing itself.
    for (const id of changes.added) {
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

    if (parts.size) {
      node[key] = parts;
    } else if (!isReplaced) {
      // Schema requires the relationship property to be either absent or not empty.
      throw new Error(`"${key}" property must not be empty, delete the property instead`);
    } else {
      delete node[key];
    }

    return changes;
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

    const parts = (entry.parts[inverseKey] ??= new PartSet());

    if (hasIdentifier(parts, fromAtId)) {
      // Already linked, do nothing.
      return;
    }

    // Mark the node as touched, need to checkpoint and add to affected node list later.
    this.#touch(context, entry);

    addIdentifier(parts, fromAtId);
    entry.node[inverseKey] = parts;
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

    const parts = entry.parts[inverseKey];

    if (!parts || !hasIdentifier(parts, fromAtId)) {
      return;
    }

    this.#touch(context, entry);
    deleteIdentifier(parts, fromAtId);

    // Schema requires the relationship property to be either absent or not empty.
    parts.size || delete entry.node[inverseKey];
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
