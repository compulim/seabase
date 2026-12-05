import { boolean, literal, object, optional, parse, type InferOutput } from 'valibot';
import { nodeSchema, type Node } from './schema/Node.ts';
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier.ts';
import { EMPTY_ITERATOR } from './noOp.ts';

type GraphTransaction = {
  delete(identifier: NodeIdentifier): boolean;
  upsert(node: Node): void;
};

type GraphController = {
  edit(transactor: (transaction: GraphTransaction) => void): Set<NodeIdentifier>;
};

type GraphUnderlyingSource = {
  start(controller: GraphController): void;
};

type GraphEntry = {
  node: Node;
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

        // Undo log of all mutations made during this transaction, replayed in reverse to rollback on failure.
        // TODO: Consider using UndoableXXX to checkpoint/restore data structure.
        const undoLog: (() => void)[] = [];

        const deleteAlias = (alias: NodeIdentifier) => {
          const prevAtId = this.#identifierAliasMap.get(alias);

          if (prevAtId) {
            this.#identifierAliasMap.delete(alias);
            undoLog.push(() => this.#identifierAliasMap.set(alias, prevAtId));
          }
        };

        const setAlias = (alias: NodeIdentifier, atId: NodeIdentifier) => {
          const prevAtId = this.#identifierAliasMap.get(alias);

          this.#identifierAliasMap.set(alias, atId);
          undoLog.push(() =>
            prevAtId ? this.#identifierAliasMap.set(alias, prevAtId) : this.#identifierAliasMap.delete(alias)
          );
        };

        const setEntry = (atId: NodeIdentifier, entry: GraphEntry | undefined) => {
          const prevEntry = this.#state.get(atId);

          if (entry) {
            this.#state.set(atId, entry);
          } else {
            this.#state.delete(atId);
          }

          undoLog.push(() => (prevEntry ? this.#state.set(atId, prevEntry) : this.#state.delete(atId)));
        };

        try {
          transactor({
            delete: identifier => {
              identifier = parse(nodeIdentifierSchema, identifier);

              const entry = this.#queryEntryByIdentifier(identifier);

              if (!entry) {
                return false;
              }

              const atId = entry.node['@id'];

              affectedNodeIdentifiers.add(atId);

              for (const alias of entry.node.identifier ?? []) {
                affectedNodeIdentifiers.add(alias);
                deleteAlias(alias);
              }

              setEntry(atId, undefined);

              return true;
            },
            upsert: node => {
              // We are validating input, however, we are not using the result from parse because it could have rebuilt the object and throwing away private fields.
              parse(nodeSchema, node);

              // TODO: If input node is not Undoable object (could be inserting a new one, or updating existing one in userland by spread clone).
              //       Then, make it an Undoable object, because we need to checkpoint/restore later.

              const atId = node['@id'];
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

              const prevEntry = this.#state.get(atId);

              // The affected node list includes itself (both @id and "identifier", including removed ones).
              affectedNodeIdentifiers.add(atId);

              for (const alias of prevEntry?.node.identifier ?? []) {
                affectedNodeIdentifiers.add(alias);

                if (!nextAliases.has(alias)) {
                  deleteAlias(alias);
                }
              }

              for (const alias of nextAliases) {
                affectedNodeIdentifiers.add(alias);
                setAlias(alias, atId);
              }

              setEntry(atId, { ...prevEntry, node });
            }
          });
        } catch (error) {
          for (const undo of undoLog.reverse()) {
            undo();
          }

          throw error;
        }

        // TODO: All checks and works done here must be work as delta and not a full traversal of the graph.
        //       Since the graph is consistent (validated) before transactor run, if we only validate affected nodes, it should be fine, tell me otherwise.

        // After transactor run:
        //
        // - Auto-inverse "hasPart" and "isPartOf" property, throw if both parent/child are changed and they are conflict of each other
        //   - "hasPart" and "isPartOf" is about the "@id" and NOT "identifier"
        //   - If any owner/owning nodes are updated as a result of auto-inversing, add that node @id and "identifier" to affected list
        // - If nothing fail, checkpoint all (affected) nodes and data structure

        this.dispatchEvent(new GraphChangeEvent('change', { affectedNodeIdentifiers }));

        return Object.freeze(affectedNodeIdentifiers);
      }
    });
  }

  #identifierAliasMap = new Map<NodeIdentifier, NodeIdentifier>();
  #state = new Map<NodeIdentifier, GraphEntry>();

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
