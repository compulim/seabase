import { createUndoable, createUndoableMap, Symbol as UndoableSymbol, type Undoable } from '@compulim/undoability';
import { boolean, literal, object, optional, parse, type InferOutput } from 'valibot';
import { nodeSchema, type Node } from './schema/Node.ts';
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier.ts';
import { EMPTY_ITERATOR } from './noOp.ts';
import type { NodeReference } from './schema/NodeReference.ts';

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
        const affectedNodeIdentifiers = new Set<NodeIdentifier>();

        // Nodes modified during this transaction, they will be checkpointed on success or restored on failure.
        const nodesToCheckpoint = new Set<Undoable<Node>>();

        try {
          transactor({
            delete: identifier => {
              identifier = parse(nodeIdentifierSchema, identifier);

              const entry = this.#queryEntryByIdentifier(identifier);

              if (!entry) {
                return false;
              }

              // AUTO-INVERSE: Work on upsert() first, then, if the node is being deleted and is a child node, all its parent should remove the deleting node from their `hasPart` property. Vice versa for deleting parent and removing it from `isPartOf` in child node.
              //               Make sure the referenced node is recorded as affected node and checkpoint it on commit.

              const atId = entry.node['@id'];

              affectedNodeIdentifiers.add(atId);

              for (const alias of entry.node.identifier ?? []) {
                affectedNodeIdentifiers.add(alias);
                this.#identifierAliasMap.delete(alias);
              }

              this.#state.delete(atId);

              return true;
            },
            upsert: (identifier, updater) => {
              identifier = parse(nodeIdentifierSchema, identifier);

              const entry = this.#queryEntryByIdentifier(identifier);

              // Updater may modify the existing undoable node in-place, it must be restored if anything failed.
              entry && nodesToCheckpoint.add(entry.node);

              // Snapshot before calling updater, as updater may modify the existing node in-place.
              const prevAtId = entry?.node['@id'];
              const prevAliases: readonly NodeIdentifier[] = Array.from(entry?.node.identifier ?? []);

              // AUTO-INVERSE: For node.hasPart and node.isPartOf, instead of relying on UndoableSet<NodeReference>, create a new Set-like object called `NodeIdentifierSet`.
              //               `Node.hasPart/isPartOf` is still of type `Set<NodeIdentifier>` to hide the detail of `NodeIdentifierSet`, userland should assume this is just a `Set<NodeIdentifier>`.
              //               `NodeIdentifierSet` is internal to us. Cannot be constructed by userland. All data stored in `NodeIdentifierSet` is trusted/validated, the node it reference must be in the graph.
              //               `NodeIdentifierSet` is a Set-like object and works similar to `createUndoableSet<NodeIdentifier>` (identifier, not reference).
              //               Userland can call `NodeIdentifierSet.add/delete` and other functions to work with the set. Argument must be verified by `valibot.is(nodeIdentifierScheme, ...)`.
              //               It expect userland might use `new Set(NodeIdentifierSet)` to spread-clone it.
              //               The part set would largely works like `UndoableSet`, but in additional:
              //               - It can record changes during `updater()` is being called, look at the commented out code below for API.
              //               - It store `NodeIdentifier`, instead of `NodeReference`, it's an expected deviation from JSON-LD.
              //               - toJSON() will return `Iterable<NodeReference>` which project from NodeIdentifier by creating object on-the-fly, so it converge to JSON-LD via JSON.stringify(). However, we don't have a story for toJSON() yet, will add later.

              // const stopRecording = recordChanges(entry?.node.hasPart); // Start recording changes, only 1 recording session at a time or otherwise throw.
              // entry?.node.hasPart.add({ '@id': '_:m-00001' });
              // const { added, removed } = stopRecording(); // Get the changes, the stop function can only be called once, otherwise throw.

              // AUTO-INVERSE: Before calling updater, start tracking to see what are changed on `hasPart` and `isPartOf` after `updater()`.
              //               - `hasPart`/`isPartOf` could be `undefined` if there are no children/parents, in that case, userland could assign a new `Set<NodeIdentifier>` object to `hasPart`/`isPartOf` property

              const node = updater(entry?.node);

              // AUTO-INVERSE: The userland could change the object behind `hasPart`/`isPartOf` property, deviate from what we pass to them.
              //               Here, we get the change list of `hasPart`/`isPartOf`:
              //               - If the userland keep our instance of `NodeIdentifierSet`, get the recorded changes
              //               - The userland set the property to `undefined`, record everything has been deleted
              //               - Otherwise, the userland is passing a new `Set<NodeIdentifier>` object (validate using valibot.set(nodeIdentifierSchema)):
              //                 - Diff changes between our previous `hasPart`/`isPartOf` and the new `hasPart`/`isPartOf` passed from the userland, record all changes
              //               At this point, we should have the "list of what has changed in `hasPart`/`isPartOf`".
              //               Also at this point, make sure `hasPart`/`isPartOf` is `NodeIdentifierSet`. If the userland pass `Set<NodeIdentifier>` to us, convert it back to `NodeIdentifierSet` (i.e. trusted). Watch out for rollback in this case.

              // AUTO-INVERSE: The core logic is here.
              //               - If this node become a child of another node (`node.isPartOf` added an identifier of a parent node), then, the `parent.hasPart` should point to this node. Vice versa for modifying `hasPart` first.
              //                 - The reference node identifier is talking about "@id", not "identifier".
              //                 - If the referenced node does not exist (child is adding a non-existing parent), throw.
              //               - If this node is removing itself as a child of another node (`node.isPartOf` removed an entry), then, the `parent.hasPart` should have this node removed. Vice versa for modifying `hasPart` first.
              //               When `edit()` had finished (i.e. commit), we should checkpoint both child node and parent node. Also their `hasPart`/`isPartOf` (which is backed by `UndoableSet` and that requires checkpointing).
              //               Based on the logic above, all nodes referenced in `hasPart`/`isPartOf` must exists in the graph at the time of commit.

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
            }
          });

          // TODO: All checks and works done here must be work as delta and not a full traversal of the graph.
          //       Since the graph is consistent (validated) before transactor run, if we only validate affected nodes, it should be fine, tell me otherwise.

          // After transactor run:
          //
          // - Auto-inverse "hasPart" and "isPartOf" property, throw if both parent/child are changed and they are conflict of each other
          //   - "hasPart" and "isPartOf" is about the "@id" and NOT "identifier"
          //   - If any owner/owning nodes are updated as a result of auto-inversing, add that node @id and "identifier" to affected list
        } catch (error) {
          for (const node of nodesToCheckpoint) {
            node[UndoableSymbol.restore]();
          }

          this.#identifierAliasMap[UndoableSymbol.restore]();
          this.#state[UndoableSymbol.restore]();

          throw error;
        }

        // Nothing failed, checkpoint all affected nodes and data structure.
        for (const node of nodesToCheckpoint) {
          node[UndoableSymbol.checkpoint]();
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
