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

  precondition.controller.edit(({ insertNode }) => {
    const person = insertNode('_:person');

    person['@type'].add('Person');
    person.identifier = new Set(['urn:com-example:person-1', 'urn:com-example:person-2']);
    person['name'] = ['John Doe'];
  });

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

/** Writes to the node inside `edit()`, errors thrown by the writer are caught, so `edit()` could still succeed. */
function writeAndCatch(
  controller: GraphController,
  graph: Graph,
  writer: (node: Node) => void,
  identifier: NodeIdentifier = '_:person'
): { readonly editError: unknown; readonly writeError: unknown } {
  let writeError: unknown;

  const editError = captureError(() =>
    controller.edit(() => {
      writeError = captureError(() => writer(graph.queryByIdentifier(identifier)!));
    })
  );

  return { editError, writeError };
}

function sortedIdentifiers(identifiers: ReadonlySet<string>): string[] {
  return Array.from(identifiers).sort();
}

scenario(
  'Graph.edit() to insert a node',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)

      .when('a node is inserted', ({ controller }) =>
        controller.edit(({ insertNode }) => {
          const person = insertNode('_:person');

          person['@type'].add('Person');
          person.identifier = new Set(['urn:com-example:person']);
          person['name'] = ['John Doe', 'Johnny'];
        })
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
  'Graph.edit() to insert a node without identifier',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)

      .when('a node without identifier is inserted', ({ controller }) =>
        controller.edit(({ insertNode }) => {
          insertNode('_:thing')['@type'].add('Thing');
        })
      )

      .then('should return @id as affected', (_, affected) => expect(sortedIdentifiers(affected)).toEqual(['_:thing']))
      .and('should be queryable by @id', ({ graph }) =>
        expect(graph.queryByIdentifier('_:thing')).toHaveProperty('@id', '_:thing')
      )
      .and('should not have identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('_:thing')).not.toHaveProperty('identifier')
      );
  },
  facility
);

scenario(
  'Graph.edit() to update a node',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when.oneOf([
        [
          'the node queried by @id is updated',
          ({ controller, graph }) =>
            controller.edit(() => {
              graph.queryByIdentifier('_:person')!['name'] = ['Jane Doe'];
            })
        ],
        [
          'the node queried by identifier is updated',
          ({ controller, graph }) =>
            controller.edit(() => {
              graph.queryByIdentifier('urn:com-example:person-1')!['name'] = ['Jane Doe'];
            })
        ]
      ])

      .then('should return @id and identifier as affected', (_, affected) =>
        expect(sortedIdentifiers(affected)).toEqual([
          '_:person',
          'urn:com-example:person-1',
          'urn:com-example:person-2'
        ])
      )
      .and('should update the node', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['Jane Doe'])
      )
      .and('should be queryable by identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person-2')).toHaveProperty('name', ['Jane Doe'])
      );
  },
  facility
);

scenario(
  'Graph.edit() to change identifier',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('one identifier is kept, one removed, and one added', ({ controller, graph }) =>
        controller.edit(() => {
          const { identifier } = graph.queryByIdentifier('_:person')!;

          identifier!.delete('urn:com-example:person-1');
          identifier!.add('urn:com-example:person-3');
        })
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

      .when('another node is inserted with the removed identifier', ({ controller }) =>
        controller.edit(({ insertNode }) => {
          const another = insertNode('_:another');

          another['@type'].add('Person');
          another.identifier = new Set(['urn:com-example:person-1']);
        })
      )

      .then('should be queryable by the reused identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person-1')).toHaveProperty('@id', '_:another')
      );
  },
  facility
);

scenario(
  'Graph.edit() to replace identifier',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('identifier is replaced with a new set', ({ controller, graph }) =>
        controller.edit(() => {
          graph.queryByIdentifier('_:person')!.identifier = new Set(['urn:com-example:person-3']);
        })
      )

      .then('should return both previous and next identifiers as affected', (_, affected) =>
        expect(sortedIdentifiers(affected)).toEqual([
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
  'Graph.edit() to remove all identifiers',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when.oneOf([
        [
          'identifier is set to undefined',
          ({ controller, graph }) =>
            controller.edit(() => {
              graph.queryByIdentifier('_:person')!.identifier = undefined;
            })
        ],
        [
          'identifier is cleared',
          ({ controller, graph }) =>
            controller.edit(() => {
              graph.queryByIdentifier('_:person')!.identifier!.clear();
            })
        ]
      ])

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
      )
      .and('should not have identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).not.toHaveProperty('identifier')
      );
  },
  facility
);

scenario(
  'Graph.edit() to insert a node without @type',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)

      .when('a node with identifier but without @type is inserted', ({ controller }) =>
        captureError(() =>
          controller.edit(({ insertNode }) => {
            insertNode('_:thing').identifier = new Set(['urn:com-example:thing']);
          })
        )
      )

      .then('should throw when edit() ends', (_, error) =>
        expect(error).toHaveProperty('message', '"@type" must contain at least 1 value')
      )
      .and('should not add the node', ({ graph }) => expect(graph.queryByIdentifier('_:thing')).toBeUndefined())
      .and('should not claim its identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:thing')).toBeUndefined()
      );
  },
  facility
);

scenario(
  'Graph.edit() to insert a node with identifier used by another node',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('another node is inserted with identifier already used by the existing node', ({ controller }) => {
        let writeError: unknown;

        const editError = captureError(() =>
          controller.edit(({ insertNode }) => {
            const another = insertNode('_:another');

            another['@type'].add('Person');

            writeError = captureError(() => {
              another.identifier = new Set(['urn:com-example:person-1']);
            });
          })
        );

        return { editError, writeError };
      })

      .then('should not throw immediately', (_, { writeError }) => expect(writeError).toBeUndefined())
      .and('should throw when edit() ends', (_, { editError }) =>
        expect(editError).toHaveProperty(
          'message',
          '"identifier" of "urn:com-example:person-1" is used by multiple nodes: _:person, _:another'
        )
      )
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
  'Graph.edit() to insert a node with identifier used as @id of another node',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('another node is inserted with identifier same as @id of the existing node', ({ controller }) =>
        captureError(() =>
          controller.edit(({ insertNode }) => {
            const another = insertNode('urn:com-example:another');

            another['@type'].add('Person');
            another.identifier = new Set(['_:person']);
          })
        )
      )

      .then('should throw when edit() ends', (_, error) =>
        expect(error).toHaveProperty(
          'message',
          '"@id" of "_:person" is used by other nodes as "identifier": urn:com-example:another'
        )
      )
      .and('should not add the conflicting node', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:another')).toBeUndefined()
      )
      .and('should keep the existing node', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('@id', '_:person')
      );
  },
  facility
);

scenario(
  'Graph.edit() to insert a node with @id used as identifier of another node',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('another node is inserted with @id same as identifier of the existing node', ({ controller }) =>
        captureError(() =>
          controller.edit(({ insertNode }) => {
            insertNode('urn:com-example:person-1')['@type'].add('Person');
          })
        )
      )

      .then('should throw when edit() ends', (_, error) =>
        expect(error).toHaveProperty(
          'message',
          '"@id" of "urn:com-example:person-1" is used by other nodes as "identifier": _:person'
        )
      )
      .and('should keep identifier pointing to the existing node', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person-1')).toHaveProperty('@id', '_:person')
      );
  },
  facility
);

scenario(
  'Graph.edit() to insert a node with @id of an existing node',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when.oneOf([
        [
          'the error is caught',
          ({ controller }) => {
            let insertError: unknown;

            const editError = captureError(() =>
              controller.edit(({ insertNode }) => {
                insertError = captureError(() => insertNode('_:person'));
              })
            );

            return { editError, insertError };
          }
        ],
        [
          'the error is not caught',
          ({ controller }) => {
            const editError = captureError(() =>
              controller.edit(({ insertNode }) => {
                insertNode('_:person');
              })
            );

            return { editError, insertError: editError };
          }
        ]
      ])

      .then('insertNode() should throw immediately', (_, { insertError }) =>
        expect(insertError).toHaveProperty('message', '"@id" of "_:person" is already used by another node')
      )
      .and('should keep the existing node', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['John Doe'])
      );
  },
  facility
);

scenario(
  'Graph.edit() with invalid property value',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)

      .when('a node is inserted with an object as a property value', ({ controller }) => {
        let writeError: unknown;

        const editError = captureError(() =>
          controller.edit(({ insertNode }) => {
            const person = insertNode('_:person');

            person['@type'].add('Person');

            writeError = captureError(() => {
              person['name'] = { givenName: 'John' };
            });

            throw writeError;
          })
        );

        return { editError, writeError };
      })

      .then('should throw immediately', (_, { writeError }) =>
        expect(writeError).toHaveProperty(
          'message',
          'Value of "name" must be an array of boolean, number, string, or node reference'
        )
      )
      .and('edit() should throw the same error', (_, { editError, writeError }) => expect(editError).toBe(writeError))
      .and('should not add the node', ({ graph }) => expect(graph.queryByIdentifier('_:person')).toBeUndefined());
  },
  facility
);

scenario(
  'Graph.edit() to delete a node by @id',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('the node is deleted by @id', ({ controller }) => {
        let result: boolean | undefined;

        const affected = controller.edit(({ deleteNode }) => {
          result = deleteNode('_:person');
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

      .when('another node is inserted with the identifier of the deleted node', ({ controller }) =>
        controller.edit(({ insertNode }) => {
          const another = insertNode('_:another');

          another['@type'].add('Person');
          another.identifier = new Set(['urn:com-example:person-1']);
        })
      )

      .then('should be queryable by the reused identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:person-1')).toHaveProperty('@id', '_:another')
      );
  },
  facility
);

scenario(
  'Graph.edit() to delete a node by identifier',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('the node is deleted by identifier', ({ controller }) => {
        let result: boolean | undefined;

        const affected = controller.edit(({ deleteNode }) => {
          result = deleteNode('urn:com-example:person-2');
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
  'Graph.edit() to delete a non-existent node',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)

      .when('a non-existent node is deleted', ({ controller }) => {
        let result: boolean | undefined;

        const affected = controller.edit(({ deleteNode }) => {
          result = deleteNode('_:non-existent');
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
      .when('a transaction inserts, updates, deletes, then inserts a conflicting node', ({ controller, graph }) =>
        captureError(() =>
          controller.edit(({ deleteNode, insertNode }) => {
            const another = insertNode('_:another');

            another['@type'].add('Person');
            another.identifier = new Set(['urn:com-example:another']);

            const person = graph.queryByIdentifier('_:person')!;

            person.identifier = new Set(['urn:com-example:person-3']);
            person['name'] = ['Jane Doe'];

            deleteNode('_:another');

            const conflict = insertNode('_:conflict');

            conflict['@type'].add('Person');
            conflict.identifier = new Set(['urn:com-example:person-3']);
          })
        )
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty(
          'message',
          '"identifier" of "urn:com-example:person-3" is used by multiple nodes: _:person, _:conflict'
        )
      )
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
          controller.edit(({ deleteNode }) => {
            deleteNode('urn:com-example:person-1');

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
        controller.edit(({ deleteNode }) => {
          deleteNode('_:person');
        })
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
        node: precondition.graph.queryByIdentifier('_:person')!
      }))

      .when('the node is updated and then the transactor throws', ({ controller, node }) =>
        captureError(() =>
          controller.edit(() => {
            node['@type'] = new Set(['Thing']);
            node['age'] = [42];
            delete node['name'];

            throw new Error('Artificial error');
          })
        )
      )

      .then('should throw', (_, error) => expect(error).toHaveProperty('message', 'Artificial error'))
      .and('should restore properties of the previously queried node', ({ node }) => {
        expect(node).toHaveProperty('name', ['John Doe']);
        expect(node).not.toHaveProperty('age');
        expect(Array.from(node['@type'])).toEqual(['Person']);
      })
      .and('should return the same node object', ({ graph, node }) =>
        expect(graph.queryByIdentifier('_:person')).toBe(node)
      );
  },
  facility
);

scenario(
  'Graph.edit() should not keep reference to the userland value',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('userland values', precondition => ({
        ...precondition,
        userlandName: ['John Doe'],
        userlandType: new Set(['Person'])
      }))

      .when('the userland values are assigned and then modified', ({ controller, userlandName, userlandType }) => {
        controller.edit(({ insertNode }) => {
          const person = insertNode('_:person');

          person['@type'] = userlandType;
          person['name'] = userlandName;
        });

        userlandName[0] = 'Jane Doe';
        userlandType.add('Thing');
      })

      .then('should not be affected by the modification of custom property', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['John Doe'])
      )
      .and('should not be affected by the modification of @type', ({ graph }) =>
        expect(Array.from(graph.queryByIdentifier('_:person')!['@type'])).toEqual(['Person'])
      );
  },
  facility
);

scenario(
  'Graph.edit() should not change @id of an existing node',
  bdd => {
    bdd
      .given('a graph with a node', createGraphWithPerson)
      .and('the node is queried', precondition => ({
        ...precondition,
        node: precondition.graph.queryByIdentifier('_:person')!
      }))

      .when('the node is modified and then its @id is changed', ({ controller, node }) =>
        captureError(() =>
          controller.edit(() => {
            node['name'] = ['Jane Doe'];
            (node as { '@id': string })['@id'] = '_:another-person';
          })
        )
      )

      .then('should throw', (_, error) => expect(error).toHaveProperty('message', '"@id" of a node cannot be changed'))
      .and('should restore the modification', ({ node }) => expect(node).toHaveProperty('name', ['John Doe']))
      .and('should keep @id', ({ graph, node }) => {
        expect(node).toHaveProperty('@id', '_:person');
        expect(graph.queryByIdentifier('_:person')).toBe(node);
      })
      .and('should not add a node with the new @id', ({ graph }) =>
        expect(graph.queryByIdentifier('_:another-person')).toBeUndefined()
      );
  },
  facility
);

scenario(
  'Graph.edit() with a temporal error',
  bdd => {
    bdd
      .given('a graph with a person', createGraphWithPerson)

      .when.oneOf([
        [
          'the error is not fixed',
          ({ controller, graph }) => ({
            fixed: false,
            ...writeAndCatch(controller, graph, node => {
              node['@type'].clear();
              (node['name'] as string[]).push('Johnny');
            })
          })
        ],
        [
          'the error is fixed in the same transaction',
          ({ controller, graph }) => ({
            fixed: true,
            ...writeAndCatch(controller, graph, node => {
              node['@type'].clear();
              (node['name'] as string[]).push('Johnny');
              node['@type'].add('Person');
            })
          })
        ]
      ])

      .then('should not throw immediately', (_, { writeError }) => expect(writeError).toBeUndefined())
      .and('should keep changes only if fixed', ({ graph }, { fixed }) =>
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

      .when(
        'a custom property is modified in-place with invalid value and the error is caught',
        ({ controller, graph }) => writeAndCatch(controller, graph, node => (node['name'] as unknown[]).push({}))
      )

      .then('should throw immediately', (_, { writeError }) =>
        expect(writeError).toHaveProperty(
          'message',
          'Element of "name" must be a boolean, number, string, or node reference'
        )
      )
      .and('edit() should not throw', (_, { editError }) => expect(editError).toBeUndefined())
      .and('should not push the invalid value', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['John Doe'])
      );
  },
  facility
);

scenario(
  'Graph.edit() with a valid property followed by an invalid property',
  bdd => {
    bdd
      .given('a graph with a person', createGraphWithPerson)

      .when(
        'a valid property is set, followed by an invalid property, and the error is caught',
        ({ controller, graph }) =>
          writeAndCatch(controller, graph, node => {
            node['name'] = ['Johnny'];
            node['nickname'] = [{}];
          })
      )

      .then('should throw immediately', (_, { writeError }) =>
        expect(writeError).toHaveProperty(
          'message',
          'Value of "nickname" must be an array of boolean, number, string, or node reference'
        )
      )
      .and('edit() should not throw', (_, { editError }) => expect(editError).toBeUndefined())
      .and('should apply the valid property', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['Johnny'])
      )
      .and('should not apply the invalid property', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).not.toHaveProperty('nickname')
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

        precondition.controller.edit(() => {
          // "constructor" and "toString" are typed as Object.prototype members.
          const node = precondition.graph.queryByIdentifier('_:person') as unknown as Record<string, unknown>;

          node['constructor'] = ['a'];
          node['toString'] = ['b'];
        });

        return precondition;
      })

      .when('the custom properties are removed', ({ controller, graph }) =>
        captureError(() =>
          controller.edit(() => {
            const node = graph.queryByIdentifier('_:person') as unknown as Record<string, unknown>;

            delete node['constructor'];
            node['toString'] = [];
          })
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
        ({ controller, graph }) =>
          captureError(() =>
            controller.edit(({ insertNode }) => {
              const other = insertNode('_:other');

              other['@type'].add('Person');
              other.identifier = new Set(['urn:com-example:person-1']);

              graph.queryByIdentifier('_:person')!.identifier!.delete('urn:com-example:person-1');
            })
          )
      )

      .then('edit() should not throw', (_, error) => expect(error).toBeUndefined())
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
  'Graph.edit() with an error asserted when edit() ends',
  bdd => {
    bdd
      .given('a graph with a person and another node', () => {
        const precondition = createGraphWithPerson();

        precondition.controller.edit(({ insertNode }) => {
          const other = insertNode('_:other');

          other['@type'].add('Person');
          other.identifier = new Set(['urn:com-example:other']);
        });

        return { ...precondition, original: precondition.graph.queryByIdentifier('_:person') };
      })

      .when.oneOf([
        [
          'the node has empty "@type"',
          ({ controller, graph }) => ({
            expectedMessage: '"@type" must contain at least 1 value',
            ...writeAndCatch(controller, graph, node => {
              node['@type'] = new Set();
              node['name'] = ['Johnny'];
            })
          })
        ],
        [
          'the node references its own identifier as part',
          ({ controller, graph }) => ({
            expectedMessage: '"isPartOf" property must not contains "@id" or "identifier" of this node',
            ...writeAndCatch(controller, graph, node => {
              node.isPartOf = new Set(['urn:com-example:person-1']);
              node['name'] = ['Johnny'];
            })
          })
        ],
        [
          'the node has "identifier" used by another node',
          ({ controller, graph }) => ({
            expectedMessage: '"identifier" of "urn:com-example:other" is used by multiple nodes: _:other, _:person',
            ...writeAndCatch(controller, graph, node => {
              node.identifier = new Set(['urn:com-example:other']);
              node['name'] = ['Johnny'];
            })
          })
        ],
        [
          'the node references a non-existent part',
          ({ controller, graph }) => ({
            expectedMessage: 'Node "_:non-existent" referenced by "isPartOf" of node "_:person" does not exist',
            ...writeAndCatch(controller, graph, node => {
              node.isPartOf = new Set(['_:non-existent']);
              node['name'] = ['Johnny'];
            })
          })
        ]
      ])

      .then('should not throw immediately', (_, { writeError }) => expect(writeError).toBeUndefined())
      .and('edit() should throw', (_, { editError, expectedMessage }) =>
        expect(editError).toHaveProperty('message', expectedMessage)
      )
      .and('should restore the node', ({ graph }) =>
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
      .and('should keep identifier of the other node', ({ graph }) =>
        expect(graph.queryByIdentifier('urn:com-example:other')).toHaveProperty('@id', '_:other')
      )
      .and('should keep the same node object', ({ graph, original }) =>
        expect(graph.queryByIdentifier('_:person')).toBe(original)
      );
  },
  facility
);

scenario(
  'Graph.edit() with custom array having holes',
  bdd => {
    bdd
      .given('a graph with a person', createGraphWithPerson)

      .when.oneOf<{ editError: unknown; insideEdit?: unknown[] | undefined }>([
        [
          'holes are added in-place',
          ({ controller, graph }) => {
            let insideEdit: unknown[] | undefined;

            const { editError } = writeAndCatch(controller, graph, node => {
              const name = node['name'] as string[];

              name[2] = 'Johnny';
              name.push(undefined as unknown as string, 'JD');
              insideEdit = [...name];
            });

            return { editError, insideEdit };
          }
        ],
        [
          'an array with holes is assigned',
          ({ controller, graph }) =>
            writeAndCatch(controller, graph, node => {
              // eslint-disable-next-line no-sparse-arrays
              node['name'] = ['John Doe', , 'Johnny', undefined, 'JD'];
            })
        ]
      ])

      .then('should not throw', (_, { editError }) => expect(editError).toBeUndefined())
      .and('should read holes as undefined inside edit()', (_, { insideEdit }) => {
        // Only in-place modification reads the array.
        typeof insideEdit === 'undefined' ||
          expect(insideEdit).toEqual(['John Doe', undefined, 'Johnny', undefined, 'JD']);
      })
      .and('should remove holes and undefined after edit()', ({ graph }) =>
        expect(graph.queryByIdentifier('_:person')).toHaveProperty('name', ['John Doe', 'Johnny', 'JD'])
      )

      .when('the transaction fails after adding holes', ({ controller, graph }) =>
        captureError(() =>
          controller.edit(() => {
            delete (graph.queryByIdentifier('_:person')!['name'] as string[])[0];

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
