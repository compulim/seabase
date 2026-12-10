import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { Graph, type GraphController } from './Graph.ts';
import { type Node } from './Node.ts';
import { type NodeIdentifier } from './schema/NodeIdentifier.ts';

const facility = { afterEach, beforeEach, describe, it };

function createGraph(): { readonly controller: GraphController; readonly graph: Graph } {
  let controller: GraphController | undefined;
  const graph = new Graph({
    start(c) {
      controller = c;
    }
  });

  if (!controller) {
    throw new Error('start() must be called when graph is constructed');
  }

  return { controller, graph };
}

function createGraphWithPerson(): { readonly controller: GraphController; readonly graph: Graph } {
  const precondition = createGraph();

  precondition.controller.edit(transaction =>
    transaction.upsert('_:person', () => ({
      '@id': '_:person',
      '@type': new Set(['Person']),
      identifier: new Set(['urn:com-example:person-1', 'urn:com-example:person-2']),
      name: ['John Doe']
    }))
  );

  return precondition;
}

function captureError(fn: () => void): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }

  return undefined;
}

function upsertAndCatch(
  controller: GraphController,
  updater: (node: Node) => Node,
  identifier: NodeIdentifier = '_:person'
): { readonly editError: unknown; readonly upsertError: unknown } {
  let upsertError: unknown;

  const editError = captureError(() =>
    controller.edit(transaction => {
      try {
        transaction.upsert(identifier, node => updater(node!));
      } catch (error) {
        upsertError = error;
      }
    })
  );

  return { editError, upsertError };
}

function sortedIdentifiers(identifiers: ReadonlySet<string>): string[] {
  return Array.from(identifiers).sort();
}

scenario(
  'Graph.upsert() to insert a node',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)

      .when('a node is upserted', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:person', () => ({
            '@id': '_:person',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person']),
            name: ['John Doe', 'Johnny']
          }))
        )
      )

      .then('should return @id and identifier as affected', (_, affected) =>
        expect(sortedIdentifiers(affected)).toEqual(['_:person', 'urn:com-example:person'])
      )
      .and('should be queryable by @id', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['John Doe', 'Johnny'])
      )
      .and('should be queryable by identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person')).toHaveProperty('@id', '_:person')
      )
      .and('should return the same node object for both @id and identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person')).toBe(graph.queryByIdentifier('_:person'))
      );
  },
  facility
);

scenario(
  'Graph.upsert() to insert a node without identifier',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)

      .when('a node without identifier is upserted', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:thing', () => ({ '@id': '_:thing', '@type': new Set(['Thing']) }))
        )
      )

      .then('should return @id as affected', (_, affected) => expect(sortedIdentifiers(affected)).toEqual(['_:thing']))
      .and('should be queryable by @id', ({ graph }) =>
        expect(graph.queryByIdentifier('_:thing')).toHaveProperty('@id', '_:thing')
      );
  },
  facility
);

scenario(
  'Graph.upsert() to update a node',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('the node is upserted with different properties and same identifier', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:person', () => ({
            '@id': '_:person',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person-1', 'urn:com-example:person-2']),
            name: ['Jane Doe']
          }))
        )
      )

      .then('should return @id and identifier as affected', (_, affected) =>
        expect(sortedIdentifiers(affected)).toEqual([
          '_:person',
          'urn:com-example:person-1',
          'urn:com-example:person-2'
        ])
      )
      .and('should replace the node', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['Jane Doe'])
      )
      .and('should be queryable by identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person-2')).toHaveProperty('name', ['Jane Doe'])
      );
  },
  facility
);

scenario(
  'Graph.upsert() to change identifier',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('the node is upserted with one identifier kept, one removed, and one added', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:person', () => ({
            '@id': '_:person',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person-2', 'urn:com-example:person-3'])
          }))
        )
      )

      .then('should return @id, kept, removed, and added identifiers as affected', (_, affected) =>
        expect(sortedIdentifiers(affected)).toEqual([
          '_:person',
          'urn:com-example:person-1',
          'urn:com-example:person-2',
          'urn:com-example:person-3'
        ])
      )
      .and('should not be queryable by removed identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person-1')).toBeUndefined()
      )
      .and('should be queryable by kept identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person-2')).toHaveProperty('@id', '_:person')
      )
      .and('should be queryable by added identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person-3')).toHaveProperty('@id', '_:person')
      )

      .when('another node is upserted with the removed identifier', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:another', () => ({
            '@id': '_:another',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person-1'])
          }))
        )
      )

      .then('should be queryable by the reused identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person-1')).toHaveProperty('@id', '_:another')
      );
  },
  facility
);

scenario(
  'Graph.upsert() to remove all identifiers',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('the node is upserted without identifier', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:person', () => ({ '@id': '_:person', '@type': new Set(['Person']) }))
        )
      )

      .then('should return @id and removed identifiers as affected', (_, affected) =>
        expect(sortedIdentifiers(affected)).toEqual([
          '_:person',
          'urn:com-example:person-1',
          'urn:com-example:person-2'
        ])
      )
      .and('should not be queryable by removed identifiers', ({ graph }) => {
        expect(graph.queryByIdentifier('urn:com-example:person-1')).toBeUndefined();
        expect(graph.queryByIdentifier('urn:com-example:person-2')).toBeUndefined();
      })
      .and('should be queryable by @id', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('@id', '_:person')
      );
  },
  facility
);

scenario(
  'Graph.upsert() to insert a node without @type',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)

      .when('a node without @type is upserted', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction => transaction.upsert('_:thing', () => ({ '@id': '_:thing' }) as unknown as Node))
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not add the node', ({ graph }) => expect(graph.queryByIdentifier('_:thing')).toBeUndefined());
  },
  facility
);

scenario(
  'Graph.upsert() with identifier used by another node',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('another node is upserted with identifier already used by the existing node', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:another', () => ({
              '@id': '_:another',
              '@type': new Set(['Person']),
              identifier: new Set(['urn:com-example:person-1'])
            }))
          )
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not add the conflicting node', ({ graph }) =>
        expect(graph.queryByIdentifier('_:another')).toBeUndefined()
      )
      .and('should keep identifier pointing to the existing node', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person-1')).toHaveProperty('@id', '_:person')
      );
  },
  facility
);

scenario(
  'Graph.upsert() with identifier used as @id of another node',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('another node is upserted with identifier same as @id of the existing node', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('urn:com-example:another', () => ({
              '@id': 'urn:com-example:another',
              '@type': new Set(['Person']),
              identifier: new Set(['_:person'])
            }))
          )
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not add the conflicting node', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:another')).toBeUndefined()
      );
  },
  facility
);

scenario(
  'Graph.upsert() with @id used as identifier of another node',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('another node is upserted with @id same as identifier of the existing node', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('urn:com-example:person-1', () => ({
              '@id': 'urn:com-example:person-1',
              '@type': new Set(['Person'])
            }))
          )
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should keep identifier pointing to the existing node', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person-1')).toHaveProperty('@id', '_:person')
      );
  },
  facility
);

scenario(
  'Graph.upsert() with invalid node',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)

      .when('a node with an object as a property value is upserted', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:person', () => ({
              '@id': '_:person',
              '@type': new Set(['Person']),
              name: { givenName: 'John' }
            }))
          )
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not add the node', ({ graph }) => expect(graph.queryByIdentifier('_:person')).toBeUndefined());
  },
  facility
);

scenario(
  'Graph.delete() by @id',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('the node is deleted by @id', ({ controller }) => {
        let result: boolean | undefined;

        const affected = controller.edit(transaction => {
          result = transaction.delete('_:person');
        });

        return { affected, result };
      })

      .then('should return true', (_, { result }) => expect(result).toBe(true))
      .and('should return @id and identifier as affected', (_, { affected }) =>
        expect(sortedIdentifiers(affected)).toEqual([
          '_:person',
          'urn:com-example:person-1',
          'urn:com-example:person-2'
        ])
      )
      .and('should not be queryable by @id', ({ graph }) => expect(graph.queryByIdentifier('_:person')).toBeUndefined())
      .and('should not be queryable by identifier', ({ graph }) => {
        expect(graph.queryByIdentifier('urn:com-example:person-1')).toBeUndefined();
        expect(graph.queryByIdentifier('urn:com-example:person-2')).toBeUndefined();
      })

      .when('another node is upserted with the identifier of the deleted node', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:another', () => ({
            '@id': '_:another',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person-1'])
          }))
        )
      )

      .then('should be queryable by the reused identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person-1')).toHaveProperty('@id', '_:another')
      );
  },
  facility
);

scenario(
  'Graph.delete() by identifier',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('the node is deleted by identifier', ({ controller }) => {
        let result: boolean | undefined;

        const affected = controller.edit(transaction => {
          result = transaction.delete('urn:com-example:person-2');
        });

        return { affected, result };
      })

      .then('should return true', (_, { result }) => expect(result).toBe(true))
      .and('should return @id and identifier as affected', (_, { affected }) =>
        expect(sortedIdentifiers(affected)).toEqual([
          '_:person',
          'urn:com-example:person-1',
          'urn:com-example:person-2'
        ])
      )
      .and('should not be queryable by @id', ({ graph }) => expect(graph.queryByIdentifier('_:person')).toBeUndefined())
      .and('should not be queryable by identifier', ({ graph }) => {
        expect(graph.queryByIdentifier('urn:com-example:person-1')).toBeUndefined();
        expect(graph.queryByIdentifier('urn:com-example:person-2')).toBeUndefined();
      });
  },
  facility
);

scenario(
  'Graph.delete() a non-existent node',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('a non-existent node is deleted', ({ controller }) => {
        let result: boolean | undefined;

        const affected = controller.edit(transaction => {
          result = transaction.delete('_:non-existent');
        });

        return { affected, result };
      })

      .then('should return false', (_, { result }) => expect(result).toBe(false))
      .and('should return nothing as affected', (_, { affected }) => expect(affected.size).toBe(0))
      .and('should keep the existing node', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('@id', '_:person')
      );
  },
  facility
);

scenario(
  'Graph.queryByIdentifier()',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('a non-existent identifier is queried', ({ graph }) => graph.queryByIdentifier('urn:com-example:unknown'))

      .then('should return undefined', (_, node) => expect(node).toBeUndefined())

      .when('an invalid identifier is queried', ({ graph }) =>
        captureError(() => graph.queryByIdentifier('not-an-identifier' as `_:${string}`))
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error));
  },
  facility
);

scenario(
  'Graph.edit() rollback when a latter operation failed',
  bdd => {
    const failing = bdd.given('a graph with a node', createGraphWithPerson).and('an event listener', precondition => {
      const listener = mock.fn();

      precondition.graph.addEventListener('change', listener);

      return { ...precondition, listener };
    });

    failing
      .when('a transaction inserts, updates, deletes, then upserts a conflicting node', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction => {
            transaction.upsert('_:another', () => ({
              '@id': '_:another',
              '@type': new Set(['Person']),
              identifier: new Set(['urn:com-example:another'])
            }));

            transaction.upsert('_:person', () => ({
              '@id': '_:person',
              '@type': new Set(['Person']),
              identifier: new Set(['urn:com-example:person-3']),
              name: ['Jane Doe']
            }));

            transaction.delete('_:another');

            transaction.upsert('_:conflict', () => ({
              '@id': '_:conflict',
              '@type': new Set(['Person']),
              identifier: new Set(['urn:com-example:person-3'])
            }));
          })
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should rollback the update', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['John Doe'])
      )
      .and('should rollback the identifier change', ({ graph }) => {
        expect(graph.queryByIdentifier('urn:com-example:person-1')).toHaveProperty('@id', '_:person');
        expect(graph.queryByIdentifier('urn:com-example:person-2')).toHaveProperty('@id', '_:person');
        expect(graph.queryByIdentifier('urn:com-example:person-3')).toBeUndefined();
      })
      .and('should rollback the insertion', ({ graph }) => {
        expect(graph.queryByIdentifier('_:another')).toBeUndefined();
        expect(graph.queryByIdentifier('urn:com-example:another')).toBeUndefined();
      })
      .and('should not add the conflicting node', ({ graph }) =>
        expect(graph.queryByIdentifier('_:conflict')).toBeUndefined()
      )
      .and('should not dispatch change event', ({ listener }) => expect(listener.mock.callCount()).toBe(0));

    failing
      .when('a transaction deletes a node, then the transactor throws', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction => {
            transaction.delete('urn:com-example:person-1');

            throw new Error('Artificial error');
          })
        )
      )

      .then('should throw the same error', (_, error) => expect(error).toHaveProperty('message', 'Artificial error'))
      .and('should rollback the deletion', ({ graph }) => {
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['John Doe']);
        expect(graph.queryByIdentifier('urn:com-example:person-1')).toHaveProperty('@id', '_:person');
        expect(graph.queryByIdentifier('urn:com-example:person-2')).toHaveProperty('@id', '_:person');
      })
      .and('should not dispatch change event', ({ listener }) => expect(listener.mock.callCount()).toBe(0))

      .when('a subsequent transaction succeeds', ({ controller }) =>
        controller.edit(transaction => transaction.delete('_:person'))
      )

      .then('should return affected identifiers of that transaction only', (_, affected) =>
        expect(sortedIdentifiers(affected)).toEqual([
          '_:person',
          'urn:com-example:person-1',
          'urn:com-example:person-2'
        ])
      )
      .and('should dispatch change event once', ({ listener }) => expect(listener.mock.callCount()).toBe(1));
  },
  facility
);

scenario(
  'Graph.edit() rollback should restore the node in-place',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)
      .and('the node is queried', precondition => ({
        ...precondition,
        node: precondition.graph.queryByIdentifier('_:person')
      }))

      .when('the node is updated and then the transactor throws', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction => {
            transaction.upsert('_:person', () => ({ '@id': '_:person', '@type': new Set(['Thing']), age: [42] }));

            throw new Error('Artificial error');
          })
        )
      )

      .then('should throw', (_, error) => expect(error).toHaveProperty('message', 'Artificial error'))
      .and('should restore properties of the previously queried node', ({ node }) => {
        expect(node).toHaveProperty('name', ['John Doe']);
        expect(node).not.toHaveProperty('age');
        expect(Array.from(node?.['@type'] ?? [])).toEqual(['Person']);
      })
      .and('should return the same node object', ({ graph, node }) =>
        expect(graph.queryByIdentifier('_:person')).toBe(node)
      );
  },
  facility
);

scenario(
  'Graph.upsert() should not keep reference to the userland node',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a userland node', precondition => ({
        ...precondition,
        userlandNode: { '@id': '_:person', '@type': new Set(['Person']), name: ['John Doe'] } as const
      }))

      .when('the userland node is upserted and then modified', ({ controller, userlandNode }) => {
        controller.edit(transaction => transaction.upsert('_:person', () => userlandNode));

        (userlandNode as { name: readonly string[] }).name = ['Jane Doe'];
      })

      .then('should not be affected by the modification', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['John Doe'])
      );
  },
  facility
);

scenario(
  'Graph.upsert() should pass undefined to updater when inserting',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)

      .when('a node is upserted', ({ controller }) => {
        const updater = mock.fn((_: Node | undefined): Node => ({
          '@id': '_:person',
          '@type': new Set(['Person'])
        }));

        controller.edit(transaction => transaction.upsert('_:person', updater));

        return updater;
      })

      .then('should call updater once with undefined', (_, updater) => {
        expect(updater.mock.callCount()).toBe(1);
        expect(updater.mock.calls[0]?.arguments).toEqual([undefined]);
      });
  },
  facility
);

scenario(
  'Graph.upsert() should pass existing node to updater when updating by identifier',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('the node is upserted by identifier', ({ controller }) => {
        let existingNode: Node | undefined;

        controller.edit(transaction =>
          transaction.upsert('urn:com-example:person-1', node => {
            existingNode = node;

            return { ...node!, name: ['Jane Doe'] };
          })
        );

        return existingNode;
      })

      .then('should pass the existing node', (_, existingNode) =>
        expect(existingNode).toHaveProperty('@id', '_:person')
      )
      .and('should update the node', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['Jane Doe'])
      );
  },
  facility
);

scenario(
  'Graph.upsert() should insert a node by its identifier',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)

      .when('a node is upserted by identifier', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('urn:com-example:person-1', () => ({
            '@id': '_:person',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person-1'])
          }))
        )
      )

      .then('should be queryable by @id', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('@id', '_:person')
      )
      .and('should be queryable by identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person-1')).toHaveProperty('@id', '_:person')
      );
  },
  facility
);

scenario(
  'Graph.upsert() should not insert a node without the queried identifier',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)

      .when('a node is upserted without the queried identifier', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:something-else', () => ({ '@id': '_:person', '@type': new Set(['Person']) }))
          )
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not insert the node', ({ graph }) => expect(graph.queryByIdentifier('_:person')).toBeUndefined());
  },
  facility
);

scenario(
  'Graph.upsert() should not insert a node with @id of an existing node',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('a node is upserted by a new identifier with @id of the existing node', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('urn:com-example:person-3', () => ({
              '@id': '_:person',
              '@type': new Set(['Thing']),
              identifier: new Set(['urn:com-example:person-3'])
            }))
          )
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should keep the existing node', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['John Doe'])
      )
      .and('should not add the new identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person-3')).toBeUndefined()
      );
  },
  facility
);

scenario(
  'Graph.upsert() should not change @id of an existing node',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)
      .and('the node is queried', precondition => ({
        ...precondition,
        node: precondition.graph.queryByIdentifier('_:person')
      }))

      .when('the updater modifies the existing node in-place and changes its @id', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:person', node => {
              (node as unknown as { name: string[] }).name = ['Jane Doe'];

              return { ...node!, '@id': '_:another-person' };
            })
          )
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should restore the in-place modification', ({ node }) => expect(node).toHaveProperty('name', ['John Doe']))
      .and('should not add a node with the new @id', ({ graph }) =>
        expect(graph.queryByIdentifier('_:another-person')).toBeUndefined()
      );
  },
  facility
);

scenario(
  'Graph.upsert() with updater modifying identifier in-place',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('the updater replaces identifier of the existing node in-place', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:person', node => {
            node!.identifier = new Set(['urn:com-example:person-3']);

            return node!;
          })
        )
      )

      .then('should return both previous and next identifiers as affected', (_, affectedNodeIdentifiers) =>
        expect(Array.from(affectedNodeIdentifiers).sort()).toEqual([
          '_:person',
          'urn:com-example:person-1',
          'urn:com-example:person-2',
          'urn:com-example:person-3'
        ])
      )
      .and('should not be queryable by previous identifier', ({ graph }) => {
        expect(graph.queryByIdentifier('urn:com-example:person-1')).toBeUndefined();
        expect(graph.queryByIdentifier('urn:com-example:person-2')).toBeUndefined();
      })
      .and('should be queryable by next identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person-3')).toHaveProperty('@id', '_:person')
      );
  },
  facility
);

scenario(
  'Graph.upsert() with updater modifying @id in-place',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('the updater changes @id of the existing node in-place', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:person', node => {
              (node as { '@id': string })['@id'] = '_:another-person';

              return node!;
            })
          )
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should restore @id', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('@id', '_:person')
      );
  },
  facility
);

scenario(
  'Graph.edit() with a caught post-upsert error',
  bdd => {
    bdd
      .given('a graph with a person', createGraphWithPerson)

      .when.oneOf([
        [
          'the error is not fixed',
          ({ controller }) => {
            let upsertError: unknown;

            const editError = captureError(() =>
              controller.edit(transaction => {
                try {
                  transaction.upsert('_:person', node => {
                    node!['@type'].clear();
                    (node!['name'] as string[]).push('Johnny');

                    return node!;
                  });
                } catch (error) {
                  upsertError = error;
                }
              })
            );

            return { editError, fixed: false, upsertError };
          }
        ],
        [
          'the error is fixed in the same transaction',
          ({ controller }) => {
            let upsertError: unknown;

            const editError = captureError(() =>
              controller.edit(transaction => {
                try {
                  transaction.upsert('_:person', node => {
                    node!['@type'].clear();
                    (node!['name'] as string[]).push('Johnny');

                    return node!;
                  });
                } catch (error) {
                  upsertError = error;
                }

                transaction.upsert('_:person', node => ({ ...node!, '@type': new Set(['Person']) }));
              })
            );

            return { editError, fixed: true, upsertError };
          }
        ]
      ])

      .then('upsert() should throw', (_, { upsertError }) =>
        expect(upsertError).toHaveProperty('message', '"@type" must contain at least 1 value')
      )
      .and('should keep changes of the failed upsert() only if fixed', ({ graph }, { fixed }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty(
          'name',
          fixed ? ['John Doe', 'Johnny'] : ['John Doe']
        )
      )
      .and('edit() should throw only if not fixed', (_, { editError, fixed }) =>
        fixed
          ? expect(editError).toBeUndefined()
          : expect(editError).toHaveProperty('message', '"@type" must contain at least 1 value')
      )
      .and('should commit or restore the node', ({ graph }) =>
        expect(Array.from(graph.queryByIdentifier('_:person')!['@type'])).toEqual(['Person'])
      );
  },
  facility
);

scenario(
  'Graph.edit() with custom property modified in-place with invalid value',
  bdd => {
    bdd
      .given('a graph with a person', createGraphWithPerson)

      .when('a custom property is modified in-place with invalid value and the error is caught', ({ controller }) => {
        let upsertError: unknown;

        const editError = captureError(() =>
          controller.edit(transaction => {
            try {
              transaction.upsert('_:person', node => {
                (node!['name'] as unknown[]).push({});

                return node!;
              });
            } catch (error) {
              upsertError = error;
            }

            // Invalid value is rejected immediately, the node remains valid.
            transaction.upsert('_:person', node => node!);
          })
        );

        return { editError, upsertError };
      })

      .then('upsert() should throw', (_, { upsertError }) =>
        expect(upsertError).toHaveProperty('message', 'Element of "name" must be a boolean, number, or string')
      )
      .and('edit() should not throw', (_, { editError }) => expect(editError).toBeUndefined())
      .and('should not push the invalid value', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['John Doe'])
      );
  },
  facility
);

scenario(
  'Graph.edit() removing custom properties named after Object.prototype members',
  bdd => {
    bdd
      .given('a graph with a person having "toString" and "constructor" custom properties', () => {
        const precondition = createGraphWithPerson();

        precondition.controller.edit(transaction =>
          transaction.upsert('_:person', node => ({ ...node!, constructor: ['a'], toString: ['b'] }))
        );

        return precondition;
      })

      .when('the custom properties are removed', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:person', node => {
              // "constructor" and "toString" are typed as Object.prototype members.
              const record = node as unknown as Record<string, unknown>;

              delete record['constructor'];
              record['toString'] = [];

              return node!;
            })
          )
        )
      )

      .then('should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should remove "constructor"', ({ graph }) =>
        expect(Object.hasOwn(graph.queryByIdentifier('_:person')!, 'constructor')).toBe(false)
      )
      .and('should remove "toString"', ({ graph }) =>
        expect(Object.hasOwn(graph.queryByIdentifier('_:person')!, 'toString')).toBe(false)
      );
  },
  facility
);

scenario(
  'Graph.edit() moving an identifier between nodes',
  bdd => {
    bdd
      .given('a graph with a person', createGraphWithPerson)

      .when(
        'the identifier is claimed by another node before it is removed from the original node',
        ({ controller }) => {
          let upsertError: unknown;

          const editError = captureError(() =>
            controller.edit(transaction => {
              transaction.upsert('_:other', () => ({ '@id': '_:other', '@type': new Set(['Person']) }));

              try {
                transaction.upsert('_:other', node => {
                  node!.identifier ??= new Set();
                  node!.identifier.add('urn:com-example:person-1');

                  return node!;
                });
              } catch (error) {
                upsertError = error;
              }

              transaction.upsert('_:person', node => {
                node!.identifier!.delete('urn:com-example:person-1');

                return node!;
              });
            })
          );

          return { editError, upsertError };
        }
      )

      .then('upsert() should throw', (_, { upsertError }) =>
        expect(upsertError).toHaveProperty(
          'message',
          '"identifier" of "urn:com-example:person-1" is already used by node "_:person"'
        )
      )
      .and('edit() should not throw', (_, { editError }) => expect(editError).toBeUndefined())
      .and('should query the identifier to the other node', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person-1')).toHaveProperty('@id', '_:other')
      )
      .and('should keep other identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person-2')).toHaveProperty('@id', '_:person')
      );
  },
  facility
);

scenario(
  'Graph.edit() with a caught post-upsert error from the returned node',
  bdd => {
    bdd
      .given('a graph with a person and another node', () => {
        const precondition = createGraphWithPerson();

        precondition.controller.edit(transaction =>
          transaction.upsert('_:other', () => ({
            '@id': '_:other',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:other'])
          }))
        );

        return { ...precondition, original: precondition.graph.queryByIdentifier('_:person') };
      })

      .when.oneOf([
        [
          'the returned node has empty "@type"',
          ({ controller }) => ({
            expectedMessage: '"@type" must contain at least 1 value',
            ...upsertAndCatch(controller, node => ({ ...node, '@type': new Set(), name: ['Johnny'] }))
          })
        ],
        [
          'the returned node references itself as part',
          ({ controller }) => ({
            expectedMessage: '"isPartOf" property must not contains "@id" or "identifier" of this node',
            ...upsertAndCatch(controller, node => ({ ...node, isPartOf: new Set(['_:person']), name: ['Johnny'] }))
          })
        ],
        [
          'the returned node has "identifier" used by another node',
          ({ controller }) => ({
            expectedMessage: '"identifier" of "urn:com-example:other" is already used by node "_:other"',
            ...upsertAndCatch(controller, node => ({
              ...node,
              identifier: new Set(['urn:com-example:other']),
              name: ['Johnny']
            }))
          })
        ]
      ])

      .then('upsert() should throw', (_, { expectedMessage, upsertError }) =>
        expect(upsertError).toHaveProperty('message', expectedMessage)
      )
      .and('edit() should not throw as the returned node is not applied', (_, { editError }) =>
        expect(editError).toBeUndefined()
      )
      .and('should not apply the returned node', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['John Doe'])
      )
      .and('should keep "@type"', ({ graph }) =>
        expect(Array.from(graph.queryByIdentifier('_:person')!['@type'])).toEqual(['Person'])
      )
      .and('should keep "identifier"', ({ graph }) =>
        expect(sortedIdentifiers(graph.queryByIdentifier('_:person')!.identifier!)).toEqual([
          'urn:com-example:person-1',
          'urn:com-example:person-2'
        ])
      )
      .and('should not have "isPartOf"', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).not.toHaveProperty('isPartOf')
      )
      .and('should keep the same node object', ({ graph, original }) =>
        expect(graph.queryByIdentifier('_:person')).toBe(original)
      );
  },
  facility
);

scenario(
  'Graph.edit() with a caught immediate error from the returned node',
  bdd => {
    bdd
      .given('a graph with a person', createGraphWithPerson)

      .when('the returned node has a valid property followed by an invalid property', ({ controller }) =>
        upsertAndCatch(controller, node => ({ ...node, name: ['Johnny'], nickname: [{}] as unknown as string[] }))
      )

      .then('upsert() should throw', (_, { upsertError }) =>
        expect(upsertError).toHaveProperty(
          'message',
          'Value of "nickname" must be an array of boolean, number, or string'
        )
      )
      .and('edit() should not throw', (_, { editError }) => expect(editError).toBeUndefined())
      .and('should not apply the valid property', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['John Doe'])
      )
      .and('should not apply the invalid property', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).not.toHaveProperty('nickname')
      );
  },
  facility
);

scenario(
  'Graph.edit() with an updater modifying the node in-place and returning another node',
  bdd => {
    bdd
      .given('a graph with a person', createGraphWithPerson)

      .when.oneOf([
        [
          'the returned node is invalid',
          ({ controller }) => ({
            applied: false,
            ...upsertAndCatch(controller, node => {
              (node['name'] as string[]).push('Johnny');

              return { ...node, '@type': new Set() };
            })
          })
        ],
        [
          'the returned node is valid',
          ({ controller }) => ({
            applied: true,
            ...upsertAndCatch(controller, node => {
              (node['name'] as string[]).push('Johnny');

              return { ...node, '@type': new Set(['Doctor']) };
            })
          })
        ],
        [
          'the returned node fixes the in-place modification',
          ({ controller }) => ({
            applied: true,
            ...upsertAndCatch(controller, node => {
              (node['name'] as string[]).push('Johnny');
              node['@type'].clear();

              return { ...node, '@type': new Set(['Doctor']) };
            })
          })
        ]
      ])

      .then('upsert() should throw only if the returned node is invalid', (_, { applied, upsertError }) =>
        applied
          ? expect(upsertError).toBeUndefined()
          : expect(upsertError).toHaveProperty('message', '"@type" must contain at least 1 value')
      )
      .and('edit() should not throw', (_, { editError }) => expect(editError).toBeUndefined())
      .and('should keep the in-place modification', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['John Doe', 'Johnny'])
      )
      .and('should apply the returned node only if it is valid', ({ graph }, { applied }) =>
        expect(Array.from(graph.queryByIdentifier('_:person')!['@type'])).toEqual(applied ? ['Doctor'] : ['Person'])
      );
  },
  facility
);

scenario(
  'Graph.edit() returning a node after an in-place error of a caught upsert()',
  bdd => {
    bdd
      .given('a graph with a person', createGraphWithPerson)

      .when('the node is spread cloned after an in-place error is caught', ({ controller }) => {
        const upsertErrors: unknown[] = [];

        const editError = captureError(() =>
          controller.edit(transaction => {
            try {
              transaction.upsert('_:person', node => {
                (node!['name'] as unknown[]).push({});

                return node!;
              });
            } catch (error) {
              upsertErrors.push(error);
            }

            try {
              transaction.upsert('_:person', node => ({ ...node!, nickname: ['Johnny'] }));
            } catch (error) {
              upsertErrors.push(error);
            }
          })
        );

        return { editError, upsertErrors };
      })

      .then('only the first upsert() should throw', (_, { upsertErrors }) =>
        expect(upsertErrors.map(error => (error as Error).message)).toEqual([
          'Element of "name" must be a boolean, number, or string'
        ])
      )
      .and('edit() should not throw', (_, { editError }) => expect(editError).toBeUndefined())
      .and('should not push the invalid value', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['John Doe'])
      )
      .and('should apply the returned node', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('nickname', ['Johnny'])
      );
  },
  facility
);

scenario(
  'Graph.edit() with a caught failed insert',
  bdd => {
    bdd
      .given('a graph with a person', createGraphWithPerson)

      .when('a node with empty "@type" is inserted and the error is caught', ({ controller }) =>
        upsertAndCatch(
          controller,
          () => ({ '@id': '_:other', '@type': new Set(), identifier: new Set(['urn:com-example:other']) }),
          '_:other'
        )
      )

      .then('upsert() should throw', (_, { upsertError }) =>
        expect(upsertError).toHaveProperty('message', '"@type" must contain at least 1 value')
      )
      .and('edit() should not throw as the node is not inserted', (_, { editError }) =>
        expect(editError).toBeUndefined()
      )
      .and('should not insert the node', ({ graph }) => expect(graph.queryByIdentifier('_:other')).toBeUndefined())
      .and('should not claim its identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:other')).toBeUndefined()
      );
  },
  facility
);

scenario(
  'Graph.upsert() with custom array having holes',
  bdd => {
    bdd
      .given('a graph with a person', createGraphWithPerson)

      .when.oneOf<{ editError: unknown; inUpdater?: unknown[] | undefined }>([
        [
          'holes are added in-place',
          ({ controller }) => {
            let inUpdater: unknown[] | undefined;

            const result = upsertAndCatch(controller, node => {
              const name = node['name'] as string[];

              name[2] = 'Johnny';
              name.push(undefined as unknown as string, 'JD');
              inUpdater = [...name];

              return node;
            });

            return { ...result, inUpdater };
          }
        ],
        [
          'the returned node has holes',
          ({ controller }) =>
            upsertAndCatch(controller, node => ({
              ...node,
              // eslint-disable-next-line no-sparse-arrays
              name: ['John Doe', , 'Johnny', undefined, 'JD'] as string[]
            }))
        ],
        [
          'the returned node has holes added in-place',
          ({ controller }) =>
            upsertAndCatch(controller, node => {
              const name = node['name'] as string[];

              name[2] = 'Johnny';
              name.push(undefined as unknown as string, 'JD');

              return { ...node };
            })
        ]
      ])

      .then('should not throw', (_, { editError }) => expect(editError).toBeUndefined())
      .and('should read holes as undefined in the updater', (_, { inUpdater }) => {
        // Only in-place updater reads the array.
        typeof inUpdater === 'undefined' ||
          expect(inUpdater).toEqual(['John Doe', undefined, 'Johnny', undefined, 'JD']);
      })
      .and('should remove holes and undefined after upsert', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['John Doe', 'Johnny', 'JD'])
      )

      .when('the transaction fails after adding holes', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction => {
            transaction.upsert('_:person', node => {
              delete (node!['name'] as string[])[0];

              return node!;
            });

            throw new Error('Artificial');
          })
        )
      )

      .then('should throw', (_, error) => expect(error).toHaveProperty('message', 'Artificial'))
      .and('should restore the custom property', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['John Doe', 'Johnny', 'JD'])
      );
  },
  facility
);
