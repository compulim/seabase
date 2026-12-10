/// <reference types="node" />

import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import * as NodeTest from 'node:test';
import { Graph, type GraphController } from './Graph.ts';
import { type Node } from './Node.ts';

type Person = Node & {
  alternateName?: [string, ...string[]] | undefined;
  name?: [string, ...string[]] | undefined;
};

function createGraph(): { readonly graph: Graph; readonly controller: GraphController } {
  let controller: GraphController | undefined;
  const graph = new Graph({
    start(c: GraphController) {
      controller = c;
    }
  });

  if (!controller) {
    throw new Error('start() must be called when graph is constructed');
  }

  return { controller, graph };
}

function assertPerson(node: Node): asserts node is Person {
  assert(node['@type'].has('Person'));
}

scenario(
  'affected node IDs should be returned and dispatched',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('an event listener', precondition => {
        const mockFn = NodeTest.mock.fn();

        precondition.graph.addEventListener('change', mockFn);

        return { ...precondition, mockFn };
      })
      .when('a node is added', precondition =>
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person', () => ({
            '@id': '_:person',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person']),
            name: ['John Doe']
          }));
        })
      )
      .then('return value should include @id and identifier', (_, affectedNodeIds) =>
        assert.deepEqual(Array.from(affectedNodeIds).sort(), ['_:person', 'urn:com-example:person'])
      )
      .and('should have called event listener', ({ mockFn }) => assert.equal(mockFn.mock.callCount(), 1));
  },
  NodeTest
);

scenario(
  'event dispatched should not affect edit()',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('an event listener', precondition => {
        const mockFn = NodeTest.mock.fn();

        precondition.graph.addEventListener('change', () => {
          throw new Error('Artifacial error');
        });

        return { ...precondition, mockFn };
      })
      .when('a node is added', precondition => {
        try {
          precondition.controller.edit(transaction => {
            transaction.upsert('_:person', () => ({
              '@id': '_:person',
              '@type': new Set(['Person']),
              identifier: new Set(['urn:com-example:person']),
              name: ['John Doe']
            }));
          });
        } catch (error) {
          return error ?? true;
        }

        return undefined;
      })
      .then('should not throw', (_, error) => assert.equal(error, undefined));
  },
  NodeTest
);

scenario(
  'auto-inverse "hasPart" property',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .when('a parent node is added and a child node is added with "isPartOf" property', precondition =>
        precondition.controller.edit(transaction => {
          transaction.upsert('_:parent', () => ({
            '@id': '_:parent',
            '@type': new Set(['Conversation']),
            identifier: new Set(['urn:com-example:parent'])
          }));

          transaction.upsert('_:child', () => ({
            '@id': '_:child',
            '@type': new Set(['Message']),
            identifier: new Set(['urn:com-example:child']),
            isPartOf: new Set(['_:parent'])
          }));
        })
      )
      .then('"hasPart" property in parent node should be set automatically', ({ graph }) => {
        assert.deepEqual(Array.from(graph.queryByIdentifier('_:parent')!.hasPart!), ['_:child']);
      })
      .and('return value should include @id and identifier of both parent and child', (_, affectedNodeIds) => {
        assert.deepEqual(Array.from(affectedNodeIds).sort(), [
          '_:child',
          '_:parent',
          'urn:com-example:child',
          'urn:com-example:parent'
        ]);
      });
  },
  NodeTest
);

scenario(
  'auto-inverse "isPartOf" property',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .when('a child node is added and a parent node is added with "hasPart" property', precondition =>
        precondition.controller.edit(transaction => {
          transaction.upsert('_:child', () => ({
            '@id': '_:child',
            '@type': new Set(['Message']),
            identifier: new Set(['urn:com-example:child'])
          }));

          transaction.upsert('_:parent', () => ({
            '@id': '_:parent',
            '@type': new Set(['Conversation']),
            hasPart: new Set(['_:child']),
            identifier: new Set(['urn:com-example:parent'])
          }));
        })
      )
      .then('"isPartOf" property in child node should be set automatically', ({ graph }) => {
        assert.deepEqual(Array.from(graph.queryByIdentifier('_:child')!.isPartOf!), ['_:parent']);
      })
      .and('return value should include @id and identifier of both parent and child', (_, affectedNodeIds) => {
        assert.deepEqual(Array.from(affectedNodeIds).sort(), [
          '_:child',
          '_:parent',
          'urn:com-example:child',
          'urn:com-example:parent'
        ]);
      });
  },
  NodeTest
);

scenario(
  'identifier alias',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node with identifier is added', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person', () => ({
            '@id': '_:person',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person'])
          }));
        });

        return precondition;
      })
      .when('the node is queried by identifier', ({ graph }) => graph.queryByIdentifier('urn:com-example:person'))
      .then('return the node', (_, node) => assert.equal(node?.['@id'], '_:person'));
  },
  NodeTest
);

scenario(
  'querying outdated identifier alias',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node with identifier is added', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person', () => ({
            '@id': '_:person',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person-1'])
          }));
        });

        return precondition;
      })
      .when('the node is updated with a new identifier', precondition => {
        return precondition.controller.edit(transaction => {
          transaction.upsert('_:person', () => ({
            '@id': '_:person',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person-2'])
          }));
        });
      })
      .then('should return both @id, new identifier, and old identifier', (_, affectedNodeIdentifiers) => {
        assert.deepEqual(Array.from(affectedNodeIdentifiers).sort(), [
          '_:person',
          'urn:com-example:person-1',
          'urn:com-example:person-2'
        ]);
      })
      .when('the node is queried by identifier', ({ graph }) => graph.queryByIdentifier('urn:com-example:person-2'))
      .then('return the node', (_, node) => assert.equal(node?.['@id'], '_:person'));
  },
  NodeTest
);

scenario(
  'sorted nodes',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a parent node is added and two child nodes are added with "temporal" property', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:parent', () => ({
            '@id': '_:parent',
            '@type': new Set(['Conversation']),
            identifier: new Set(['urn:com-example:parent'])
          }));

          transaction.upsert('_:child-1', () => ({
            '@id': '_:child-1',
            '@type': new Set(['Message']),
            identifier: new Set(['urn:com-example:child:1']),
            isPartOf: new Set(['_:parent']),
            temporal: new Date().toISOString()
          }));

          transaction.upsert('_:child-2', () => ({
            '@id': '_:child-2',
            '@type': new Set(['Message']),
            identifier: new Set(['urn:com-example:child:2']),
            isPartOf: new Set(['_:parent']),
            temporal: new Date().toISOString()
          }));
        });

        return precondition;
      })
      .when('getSortedPartIdentifiers()', ({ graph }) =>
        graph.getSortedPartIdentifiers('_:parent', { ascending: true, by: 'temporal' })
      )
      .then('should return in sorted order', (_, outcome) =>
        assert.deepEqual(Array.from(outcome), ['_:child-1', '_:child-2'])
      );
  },
  NodeTest
);

scenario(
  'conflict should roll back',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('two nodes are added', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            name: ['John Doe']
          }));

          transaction.upsert('_:person-2', () => ({
            '@id': '_:person-2',
            '@type': new Set(['Person']),
            name: ['Mary Doe']
          }));
        });

        return precondition;
      })
      .when('two nodes are modified with the second node having conflict', precondition => {
        try {
          precondition.controller.edit(transaction => {
            transaction.upsert('_:person-1', () => ({
              '@id': '_:person-1',
              '@type': new Set(['Person']),
              identifier: new Set(['urn:com-example:person:1']),
              name: ['Peter Doe']
            }));

            transaction.upsert('_:person-2', () => ({
              '@id': '_:person-2',
              '@type': new Set(['Person']),
              identifier: new Set(['_:person-2']), // Conflict with @id.
              name: ['Jane Doe']
            }));
          });
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should throw', (_, outcome) => assert(outcome instanceof Error))
      .and('should restore the non-conflicting node', precondition => {
        const node = precondition.graph.queryByIdentifier('_:person-1');

        assert(node);
        assertPerson(node);

        assert.deepEqual(node.name, ['John Doe']);
      })
      .and('should restore alias map', precondition =>
        assert.equal(precondition.graph.queryByIdentifier('urn:com-example:person:1'), undefined)
      );
  },
  NodeTest
);

scenario(
  'dirty read',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node is added', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person:1']),
            name: ['John Doe']
          }));
        });

        return precondition;
      })
      .when('the node is being updated', precondition => {
        let dirtyCloneQueriedByAtId: Person | undefined;
        let dirtyCloneQueriedByNextIdentifier: Person | undefined;
        let dirtyCloneQueriedByPreviousIdentifier: Person | undefined;

        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', node => {
            assert(node);
            assertPerson(node);

            node.identifier = new Set(['urn:com-example:person:2']);
            node.name = ['Peter Doe'];

            return node;
          });

          dirtyCloneQueriedByAtId = precondition.graph.queryByIdentifier('_:person-1');
          dirtyCloneQueriedByNextIdentifier = precondition.graph.queryByIdentifier('urn:com-example:person:2');
          dirtyCloneQueriedByPreviousIdentifier = precondition.graph.queryByIdentifier('urn:com-example:person:1');
        });

        return { dirtyCloneQueriedByAtId, dirtyCloneQueriedByNextIdentifier, dirtyCloneQueriedByPreviousIdentifier };
      })
      .then('should dirty read on @id', (_, outcome) => {
        assert(outcome.dirtyCloneQueriedByAtId);
        assert.equal(outcome.dirtyCloneQueriedByAtId.name, 'Peter Doe');
      })
      .and('should dirty read on next identifier', (_, outcome) => {
        assert(outcome.dirtyCloneQueriedByNextIdentifier);
        assert.equal(outcome.dirtyCloneQueriedByNextIdentifier.name, 'Peter Doe');
      })
      .and('should dirty read on previous identifier', (_, outcome) =>
        assert.equal(outcome.dirtyCloneQueriedByPreviousIdentifier, undefined)
      );
  },
  NodeTest
);

scenario(
  'updating node with and without conflicts',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node is added', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            name: ['John Doe']
          }));
        });

        return precondition;
      })
      .when('the node is being updated', precondition => {
        let upsertingNode: Person | undefined;

        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', node => {
            upsertingNode = node;

            assert(node);
            assertPerson(node);

            node.name = ['Peter Doe'];

            return node;
          });
        });

        return upsertingNode;
      })
      .then('should commit', precondition => {
        const node = precondition.graph.queryByIdentifier('_:person-1');

        assert(node);
        assertPerson(node);

        assert.deepEqual(node.name, ['Peter Doe']);
      })
      .and('should reference equal', (precondition, outcome) =>
        assert.equal(precondition.graph.queryByIdentifier('_:person-1'), outcome)
      )
      .when('the node is being updated and is conflicted', precondition => {
        try {
          precondition.controller.edit(transaction => {
            transaction.upsert('_:person-1', node => {
              assert(node);
              assertPerson(node);

              // Intentionally set "name" property before the conflicting "identifier" property.
              node.name = ['David Doe'];

              node.identifier = new Set(['_:person-1']); // Conflict with "@id" property.

              return node;
            });
          });
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should throw', (_, outcome) => assert.equal(outcome instanceof Error, true))
      .and('should be restore', precondition => {
        const node = precondition.graph.queryByIdentifier('_:person-1');

        assert(node);
        assertPerson(node);

        assert.deepEqual(node.name, ['Peter Doe']);
      });
  },
  NodeTest
);

scenario(
  'inserting a node with queried identifier in "@id" property',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .when('a node is inserted', precondition =>
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            name: ['John Doe']
          }));
        })
      )
      .then('should be inserted into the graph', precondition => {
        const node = precondition.graph.queryByIdentifier('_:person-1');

        assert(node);
        assertPerson(node);

        assert.deepEqual(node.name, ['John Doe']);
      });
  },
  NodeTest
);

scenario(
  'inserting a node with queried identifier in "identifier" property',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .when('a node is inserted with queried identifier in "identifier" property', precondition =>
        precondition.controller.edit(transaction => {
          transaction.upsert('urn:com-example:person:1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person:1']),
            name: ['John Doe']
          }));
        })
      )
      .then('should be inserted into the graph', precondition => {
        const node = precondition.graph.queryByIdentifier('urn:com-example:person:1');

        assert(node);
        assertPerson(node);

        assert.deepEqual(node.name, ['John Doe']);
      });
  },
  NodeTest
);

scenario(
  'inserting a node with queried identifier not in "@id" nor "identifier" property',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .when('a node is inserted with queried identifier not in "@id" nor "identifier" property', precondition => {
        try {
          precondition.controller.edit(transaction => {
            transaction.upsert('_:something-else', () => ({
              '@id': '_:person-1', // Conflict: either @id or identifier must be "_:something-else".
              '@type': new Set(['Person']),
              identifier: new Set(['urn:com-example:person:1'])
            }));
          });
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should throw', (_, error) => assert.equal(error instanceof Error, true));
  },
  NodeTest
);

scenario(
  'updating a node with the queried identifier removed from the "identifier" property',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node is inserted', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person:1']),
            name: ['John Doe']
          }));
        });

        return precondition;
      })
      .when('the queried identifier is removed from the "identifier" property', precondition =>
        precondition.controller.edit(transaction => {
          transaction.upsert('urn:com-example:person:1', node => {
            assert(node);
            assertPerson(node);

            node.identifier = new Set(['urn:com-example:person:2']);
            node.name = ['Peter Doe'];

            return node;
          });
        })
      )
      .then('should have updated the node', precondition => {
        const node = precondition.graph.queryByIdentifier('urn:com-example:person:2');

        assert(node);
        assertPerson(node);

        assert.deepEqual(node.name, ['Peter Doe']);
        assert(node.identifier);
        assert.deepEqual(Array.from(node.identifier), ['urn:com-example:person:2']);
      })
      .and('query by both "@id" and new "identifier" property should yield the same result', precondition =>
        assert.equal(
          precondition.graph.queryByIdentifier('_:person-1'),
          precondition.graph.queryByIdentifier('urn:com-example:person:2')
        )
      );
  },
  NodeTest
);

scenario(
  'updating a node with the queried identifier removed from the "@id" property',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node is inserted', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person:1']),
            name: ['John Doe']
          }));
        });

        return precondition;
      })
      .when('the queried identifier is removed from the "identifier" property', precondition => {
        try {
          precondition.controller.edit(transaction => {
            transaction.upsert('_:person-1', node => {
              assert(node);
              assertPerson(node);

              // @ts-expect-error "@id" is read-only.
              node['@id'] = '_:person-2'; // Conflict;
              node.name = ['Peter Doe'];

              return node;
            });
          });
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should throw', (_, error) => assert.equal(error instanceof Error, true))
      .and('should restore the node', precondition => {
        const node = precondition.graph.queryByIdentifier('_:person-1');

        assert(node);
        assertPerson(node);

        assert.deepEqual(node.name, ['John Doe']);
      });
  },
  NodeTest
);

scenario(
  'updating a node by switching the value between "@id" and "identifier" properties',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node is inserted', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person:1']),
            name: ['John Doe']
          }));
        });

        return precondition;
      })
      .when('switching the value between "@id" and "identifier" properties', precondition => {
        try {
          precondition.controller.edit(transaction => {
            transaction.upsert('_:person-1', node => {
              assert(node);
              assertPerson(node);

              // @ts-expect-error "@id" is read-only.
              node['@id'] = 'urn:com-example:person:1'; // Conflict: @id should not be changed.
              node.identifier!.clear();
              node.identifier!.add('_:person-1');
              node.name = ['Peter Doe'];

              return node;
            });
          });
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should throw', (_, error) => assert.equal(error instanceof Error, true))
      .and('should restore', precondition => {
        const node = precondition.graph.queryByIdentifier('_:person-1');

        assert(node);
        assertPerson(node);

        assert.deepEqual(node.name, ['John Doe']);
      });
  },
  NodeTest
);

scenario(
  'deleting a node by "@id" property',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node is inserted', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person:1']),
            name: ['John Doe']
          }));
        });

        return precondition;
      })
      .when('the node is deleted by "@id" property', precondition => {
        let deleteReturnValue: boolean | undefined;

        const affectedNodeIdentifiers = precondition.controller.edit(transaction => {
          deleteReturnValue = transaction.delete('_:person-1');
        });

        return { affectedNodeIdentifiers, deleteReturnValue };
      })
      .then('should return affected node identifiers', (_, outcome) =>
        assert.deepEqual(Array.from(outcome.affectedNodeIdentifiers).sort(), ['_:person-1', 'urn:com-example:person:1'])
      )
      .and('delete() should return true', (_, outcome) => assert.equal(outcome.deleteReturnValue, true))
      .and('should be deleted', precondition =>
        // Intentionally queried by "identifier" property.
        assert.equal(precondition.graph.queryByIdentifier('urn:com-example:person:1'), undefined)
      );
  },
  NodeTest
);

scenario(
  'deleting a node by "@identifier" property',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node is inserted', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person:1']),
            name: ['John Doe']
          }));
        });

        return precondition;
      })
      .when('the node is deleted by "@id" property', precondition => {
        let deleteReturnValue: boolean | undefined;

        const affectedNodeIdentifiers = precondition.controller.edit(transaction => {
          deleteReturnValue = transaction.delete('urn:com-example:person:1');
        });

        return { affectedNodeIdentifiers, deleteReturnValue };
      })
      .then('should return affected node identifiers', (_, outcome) =>
        assert.deepEqual(Array.from(outcome.affectedNodeIdentifiers).sort(), ['_:person-1', 'urn:com-example:person:1'])
      )
      .and('delete() should return true', (_, outcome) => assert.equal(outcome.deleteReturnValue, true))
      .and('should be deleted', precondition =>
        // Intentionally queried by "@id" property.
        assert.equal(precondition.graph.queryByIdentifier('_:person-1'), undefined)
      );
  },
  NodeTest
);

scenario(
  'deleting a non-existing node',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node is inserted', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person:1']),
            name: ['John Doe']
          }));
        });

        return precondition;
      })
      .when('a non-existing node is being deleted', precondition => {
        let deleteReturnValue: boolean | undefined;

        const affectedNodeIdentifiers = precondition.controller.edit(transaction => {
          deleteReturnValue = transaction.delete('_:something-else');
        });

        return { affectedNodeIdentifiers, deleteReturnValue };
      })
      .then('should return no affected node identifiers', (_, outcome) =>
        assert.deepEqual(Array.from(outcome.affectedNodeIdentifiers), [])
      )
      .and('delete() should return false', (_, outcome) => assert.equal(outcome.deleteReturnValue, false));
  },
  NodeTest
);

scenario(
  'inserting a node with "@id" occupied by another node "identifier" property',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node is inserted', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person:1']),
            name: ['John Doe']
          }));
        });

        return precondition;
      })
      .when('a new node is inserted with "@id" conflicting with the existing node', precondition => {
        try {
          precondition.controller.edit(transaction => {
            transaction.upsert('_:person-2', () => ({
              '@id': 'urn:com-example:person:1', // Conflict: already occupied by another node "identifier" property.
              '@type': new Set(['Person']),
              name: ['Peter Doe']
            }));
          });
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should throw', (_, outcome) => assert.equal(outcome instanceof Error, true));
  },
  NodeTest
);

scenario(
  'inserting a node with "identifier" occupied by another node "identifier" property',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node is inserted', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person:1']),
            name: ['John Doe']
          }));
        });

        return precondition;
      })
      .when('a new node is inserted with "@id" conflicting with the existing node', precondition => {
        try {
          precondition.controller.edit(transaction => {
            transaction.upsert('_:person-2', () => ({
              '@id': '_:person-2',
              '@type': new Set(['Person']),
              identifier: new Set(['urn:com-example:person:1']), // Conflict: already occupied by another node "identifier" property.
              name: ['Peter Doe']
            }));
          });
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should throw', (_, outcome) => assert.equal(outcome instanceof Error, true));
  },
  NodeTest
);

scenario(
  'updating a node with "identifier" occupied by another node "identifier" property',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('2 nodes are inserted', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person:1']),
            name: ['John Doe']
          }));

          transaction.upsert('_:person-2', () => ({
            '@id': '_:person-2',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person:2']),
            name: ['Mary Doe']
          }));
        });

        return precondition;
      })
      .when.oneOf([
        [
          'the second node is updated with "identifier" property occupied by another node "@id" property',
          precondition => {
            try {
              precondition.controller.edit(transaction => {
                transaction.upsert('_:person-2', node => {
                  assert(node);
                  assert(node.identifier);

                  node.identifier.clear();
                  node.identifier.add('_:person-1'); // Conflict: occupied by another node "@id" property.

                  return node;
                });
              });
            } catch (error) {
              return error;
            }

            return undefined;
          }
        ],
        [
          'the second node is updated with "identifier" property occupied by another node "identifier" property',
          precondition => {
            try {
              precondition.controller.edit(transaction => {
                transaction.upsert('_:person-2', node => {
                  assert(node);
                  assert(node.identifier);

                  node.identifier.clear();
                  node.identifier.add('urn:com-example:person:1'); // Conflict: occupied by another node "identifier" property.

                  return node;
                });
              });
            } catch (error) {
              return error;
            }

            return undefined;
          }
        ]
      ])
      .then('should throw', (_, outcome) => assert.equal(outcome instanceof Error, true));
  },
  NodeTest
);

scenario(
  'upsert catching error should commit earlier upsert',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => {
            return {
              '@id': '_:person-1',
              '@type': new Set(['Person']),
              name: ['John Doe']
            };
          });
        });

        return precondition;
      })
      .when('editing with a conflict but caught', precondition => {
        let innerError: any;

        try {
          precondition.controller.edit(transaction => {
            transaction.upsert('_:person-1', node => {
              assert(node);
              assertPerson(node);
              assert(node.name);

              node.name[0] = 'Peter Doe';

              return node;
            });

            try {
              transaction.upsert('_:person-1', node => {
                assert(node);
                assertPerson(node);

                node.identifier = new Set(['_:person-1']); // Intentional conflict to trigger error.

                return node;
              });
            } catch (error) {
              innerError = error;
            }
          });
        } catch (error) {
          return { innerError, outerError: error };
        }

        return { innerError, outerError: undefined };
      })
      .then('upsert should throw', (_, outcome) => assert.equal(outcome.innerError instanceof Error, true))
      .and('commit should not throw as the error is caught', (_, outcome) =>
        assert.equal(outcome.outerError, undefined)
      )
      .and('should commit earlier upsert', precondition => {
        const node = precondition.graph.queryByIdentifier('_:person-1');

        assert(node);
        assertPerson(node);

        assert.deepEqual(node.name, ['Peter Doe']);
      });
  },
  NodeTest
);

scenario(
  'throw when custom property value is not contained in an array',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .when('a node is upserted with custom property of primitive type', precondition => {
        try {
          precondition.controller.edit(transaction => {
            transaction.upsert('_:person-1', () => {
              return {
                '@id': '_:person-1',
                '@type': new Set(['Person']),
                name: 'John Doe' // Should throw because property value is not an array.
              };
            });
          });
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should throw', (_, outcome) => assert.equal(outcome instanceof Error, true));
  },
  NodeTest
);

scenario(
  'conflict should roll back @type property',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            name: ['John Doe']
          }));
        });

        return precondition;
      })
      .when('the node has @type updated but hit a conflict later', precondition => {
        let innerError: any;

        try {
          precondition.controller.edit(transaction => {
            transaction.upsert('_:person-1', node => {
              assert(node);

              node['@type'].clear(); // Must keep UndoableSet and not spread-cloning to new one.
              node['@type'].add('Doctor');

              return node;
            });

            try {
              transaction.upsert('_:person-1', node => {
                assert(node);

                node.identifier = new Set(['_:person-1']); // Intentional conflict.

                return node;
              });
            } catch (error) {
              innerError = error;

              throw error; // Uncaught errors roll back the transaction.
            }
          });
        } catch (error) {
          return { innerError, outerError: error };
        }

        return { innerError, outerError: undefined };
      })
      .then('conflicting upsert() should throw', (_, outcome) =>
        assert.equal(outcome.innerError instanceof Error, true)
      )
      .and('edit() should throw', (_, outcome) => assert.equal(outcome.outerError instanceof Error, true))
      .and("the node['@type'] should roll back", precondition => {
        const node = precondition.graph.queryByIdentifier('_:person-1');

        assert(node);

        assert.deepEqual(Array.from(node['@type']), ['Person']);
      });
  },
  NodeTest
);

scenario(
  'failing upsert should not stop subsequent edits',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            name: ['John Doe']
          }));
        });

        return precondition;
      })
      .when('upsert twice with first failing', precondition => {
        let secondUpsert = NodeTest.mock.fn((node: Node | undefined) => {
          assert(node);

          return node;
        });

        let innerError1: any;
        let innerError2: any;
        let outerError: any;

        try {
          precondition.controller.edit(transaction => {
            try {
              transaction.upsert('_:person-1', node => {
                assert(node);

                node.identifier = new Set(['_:person-1']);

                return node;
              });
            } catch (error) {
              innerError1 = error;
            }

            try {
              transaction.upsert('_:person-1', secondUpsert);
            } catch (error) {
              innerError2 = error;
            }
          });
        } catch (error) {
          outerError = error;
        }

        return { innerError1, innerError2, outerError, secondUpsert };
      })
      .then('should throw on first upsert()', (_, outcome) => assert.equal(outcome.innerError1 instanceof Error, true))
      .and('should not throw on second upsert()', (_, outcome) => assert.equal(outcome.innerError2, undefined))
      .and('second updater should be called', (_, outcome) => assert.equal(outcome.secondUpsert.mock.callCount(), 1))
      .and('should not throw on commit', (_, outcome) => assert.equal(outcome.outerError, undefined));
  },
  NodeTest
);

scenario(
  'delete node, conflict, should rollback',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            name: ['John Doe']
          }));
        });

        return precondition;
      })
      .when('the node is deleted and an exception happen inside edit()', precondition => {
        try {
          precondition.controller.edit(transaction => {
            transaction.delete('_:person-1');

            throw new Error('Artificial error');
          });
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should throw', (_, outcome) => assert.equal(outcome instanceof Error, true))
      .and('should rollback the deletion', precondition => {
        const node = precondition.graph.queryByIdentifier('_:person-1');

        assert(node);
        assertPerson(node);

        assert.deepEqual(node.name, ['John Doe']);
      });
  },
  NodeTest
);

scenario(
  'editing custom property outside of edit should succeed but fail immediately',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            name: ['John Doe']
          }));
        });

        const node = precondition.graph.queryByIdentifier('_:person-1');

        assert(node);
        assertPerson(node);
        assert(node.name);

        return { ...precondition, node: node as typeof node & { name: [string, ...string[]] } };
      })
      .when.oneOf([
        [
          'inline edit the array',
          ({ node }) => {
            try {
              node.name[0] = 'Peter Doe'; // Note: this should be UndoableArray.
            } catch (error) {
              return error;
            }

            return undefined;
          }
        ],
        [
          'setting a new array',
          ({ node }) => {
            try {
              node.name = ['Peter Doe']; // Note: this should be Undoable.
            } catch (error) {
              return error;
            }

            return undefined;
          }
        ]
      ])
      .then('should throw', (_, outcome) => assert.equal(outcome instanceof Error, true));
  },
  NodeTest
);

scenario(
  'replace a node with another instance while having original modified then rollback',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('two nodes', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            name: ['John Doe']
          }));

          transaction.upsert('_:person-2', () => ({
            '@id': '_:person-2',
            '@type': new Set(['Person']),
            name: ['Mary Doe']
          }));
        });

        return precondition;
      })
      .when('upserting the first node with new spread clone while the second has conflict', precondition => {
        try {
          precondition.controller.edit(transaction => {
            transaction.upsert('_:person-1', node => {
              assert(node);
              assertPerson(node);
              assert(node.name);

              node.name[0] = 'Peter Doe'; // Modify name but not committing this instance.

              return {
                // Another copy.
                '@id': '_:person-1',
                '@type': new Set(['Person']),
                name: ['David Doe']
              };
            });

            transaction.upsert('_:person-2', node => {
              assert(node);

              node.identifier ??= new Set();
              node.identifier.add('_:person-2'); // Conflict.

              return node;
            });
          });
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should throw', (_, outcome) => assert.equal(outcome instanceof Error, true))
      .and('should roll back the first node', precondition => {
        const node = precondition.graph.queryByIdentifier('_:person-1');

        assert(node);
        assertPerson(node);

        assert.deepEqual(node.name, ['John Doe']);
      });
  },
  NodeTest
);

scenario(
  'switching property of a node',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node with two custom properties', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            alternateName: ['Johnny'],
            name: ['John Doe']
          }));
        });

        return precondition;
      })
      .when('the properties are switched', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', node => {
            assert(node);
            assertPerson(node);

            const alternateName = node.alternateName;
            const name = node.name;

            node.alternateName = name;
            node.name = alternateName;

            return node;
          });
        });
      })
      .then('should switch', precondition => {
        const node = precondition.graph.queryByIdentifier('_:person-1');

        assert(node);
        assertPerson(node);

        assert.deepEqual(node.alternateName, ['John Doe']);
        assert.deepEqual(node.name, ['Johnny']);
      });
  },
  NodeTest
);

scenario(
  'switching "hasPart" and "isPartOf" of a node',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('3 nodes in a chain', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:a', () => ({ '@id': '_:a', '@type': new Set(['Thing']) }));
          transaction.upsert('_:b', () => ({ '@id': '_:b', '@type': new Set(['Thing']), isPartOf: new Set(['_:a']) }));
          transaction.upsert('_:c', () => ({ '@id': '_:c', '@type': new Set(['Thing']), isPartOf: new Set(['_:b']) }));
        });

        return precondition;
      })
      .when('the properties of the middle node are switched', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:b', node => {
            assert(node);

            const { hasPart, isPartOf } = node;

            node.hasPart = isPartOf;
            node.isPartOf = hasPart;

            return node;
          });
        });
      })
      .then('should switch', ({ graph }) => {
        const node = graph.queryByIdentifier('_:b');

        assert.deepEqual(node?.hasPart, new Set(['_:a']));
        assert.deepEqual(node?.isPartOf, new Set(['_:c']));
      })
      .and('should update inverse of other nodes', ({ graph }) => {
        assert.deepEqual(graph.queryByIdentifier('_:a')?.hasPart, undefined);
        assert.deepEqual(graph.queryByIdentifier('_:a')?.isPartOf, new Set(['_:b']));
        assert.deepEqual(graph.queryByIdentifier('_:c')?.hasPart, new Set(['_:b']));
        assert.deepEqual(graph.queryByIdentifier('_:c')?.isPartOf, undefined);
      });
  },
  NodeTest
);

scenario(
  'conflict in upsert should not rollback earlier edits in same upsert',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('a node', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            name: ['John Doe']
          }));
        });

        return precondition;
      })
      .when('the node is edited', precondition => {
        let innerError: any;
        let innerName;

        precondition.controller.edit(transaction => {
          try {
            transaction.upsert('_:person-1', node => {
              assert(node);
              assertPerson(node);
              assert(node.name);

              node.name[0] = 'David Doe';
              node.identifier = new Set(['_:person-1']); // Throw.

              return node;
            });
          } catch (error) {
            innerError = error; // Should throw.
          }

          // Should dirty read.
          const node = precondition.graph.queryByIdentifier('_:person-1');

          assert(node);
          assertPerson(node);
          assert(node.name);

          innerName = node.name[0]; // Should be "David Doe".

          // Edit completed successfully (despite conflict), everything should commit.
        });

        return { innerError, innerName };
      })
      .then('upsert conflict should throw', (_, outcome) => assert.equal(outcome.innerError instanceof Error, true))
      .and('should not roll back inside edit()', (_, outcome) => assert.equal(outcome.innerName, 'David Doe'))
      .and('should not roll back outside edit()', precondition => {
        const node = precondition.graph.queryByIdentifier('_:person-1');

        assert(node);
        assertPerson(node);

        assert.deepEqual(node.name, ['David Doe']);
      });
  },
  NodeTest
);

scenario(
  '3-step swapping "identifier" between 2 nodes',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('2 nodes are inserted', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person:1']),
            name: ['John Doe']
          }));

          transaction.upsert('_:person-2', () => ({
            '@id': '_:person-2',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person:2']),
            name: ['Mary Doe']
          }));
        });

        return precondition;
      })
      .when('3-step swapping the "identifier"', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', node => {
            assert(node);
            assertPerson(node);
            assert(node.identifier);

            node.identifier.clear();

            return node;
          });

          transaction.upsert('_:person-2', node => {
            assert(node);
            assertPerson(node);
            assert(node.identifier);

            node.identifier.clear();
            node.identifier.add('urn:com-example:person:1');

            return node;
          });

          transaction.upsert('_:person-1', node => {
            assert(node);
            assertPerson(node);

            node.identifier ??= new Set();
            node.identifier.add('urn:com-example:person:2');

            return node;
          });
        });
      })
      .then('first node should have identifier of the second node', precondition => {
        const node = precondition.graph.queryByIdentifier('_:person-1');

        assert(node);
        assert(node.identifier);

        assert.deepEqual(Array.from(node.identifier), ['urn:com-example:person:2']);
      })
      .and('second node should have identifier of the first node', precondition => {
        const node = precondition.graph.queryByIdentifier('_:person-2');

        assert(node);
        assert(node.identifier);

        assert.deepEqual(Array.from(node.identifier), ['urn:com-example:person:1']);
      });
  },
  NodeTest
);

scenario(
  'referencing a non-existent node',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .when.oneOf([
        [
          'a node is added with "hasPart" property pointing to a non-existing node',
          precondition => {
            let innerError: any;
            let outerError: any;

            try {
              precondition.controller.edit(transaction => {
                try {
                  transaction.upsert('_:conversation', () => ({
                    '@id': '_:conversation',
                    '@type': new Set(['Conversation']),
                    hasPart: new Set(['_:message-1'])
                  }));
                } catch (error) {
                  innerError = error;
                }
              });
            } catch (error) {
              outerError = error;
            }

            return { innerError, outerError };
          }
        ],
        [
          'a node is added with "isPartOf" property pointing to a non-existing node',
          precondition => {
            let innerError: any;
            let outerError: any;

            try {
              precondition.controller.edit(transaction => {
                try {
                  transaction.upsert('_:message-1', () => ({
                    '@id': '_:message-1',
                    '@type': new Set(['Message']),
                    isPartOf: new Set(['_:conversation'])
                  }));
                } catch (error) {
                  innerError = error;
                }
              });
            } catch (error) {
              outerError = error;
            }

            return { innerError, outerError };
          }
        ]
      ])
      .then('upsert() should not throw as the referenced node could be inserted later', (_, outcome) =>
        assert.equal(outcome.innerError, undefined)
      )
      .and('edit() should throw as the referenced node is not inserted', (_, outcome) =>
        assert.equal(outcome.outerError instanceof Error, true)
      )
      .and('should not insert the node', precondition => {
        assert.equal(precondition.graph.queryByIdentifier('_:conversation'), undefined);
        assert.equal(precondition.graph.queryByIdentifier('_:message-1'), undefined);
      });
  },
  NodeTest
);

scenario(
  'deleting a referenced node in same transaction',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .when(
        'a parent and child node is inserted and the child node is deleted at the end of the transaction',
        precondition => {
          let error: any;
          let deleteReturnValue: boolean | undefined;

          try {
            precondition.controller.edit(transaction => {
              transaction.upsert('_:message-1', () => ({
                '@id': '_:message-1',
                '@type': new Set(['Message'])
              }));

              transaction.upsert('_:conversation', () => ({
                '@id': '_:conversation',
                '@type': new Set(['Conversation']),
                hasPart: new Set(['_:message-1'])
              }));

              // When child node is removed, the auto-inverse logic should remove it from "hasPart" property of the parent node.
              deleteReturnValue = transaction.delete('_:message-1');
            });
          } catch (error) {
            error = error;
          }

          return { deleteReturnValue, error };
        }
      )
      .then('delete() should return true', (_, outcome) => assert.equal(outcome.deleteReturnValue, true))
      .and('edit() should not throw', (_, outcome) => assert.equal(outcome.error, undefined))
      .and('parent node should no longer reference the child node', precondition => {
        const node = precondition.graph.queryByIdentifier('_:conversation');

        assert(node);
        assert.equal(node.hasPart, undefined);
      });
  },
  NodeTest
);

scenario(
  'upserting with spread-clone of another node should not link to its custom properties',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .and('2 nodes', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => ({
            '@id': '_:person-1',
            '@type': new Set(['Person']),
            name: ['John Doe']
          }));

          transaction.upsert('_:person-2', () => ({
            '@id': '_:person-2',
            '@type': new Set(['Person']),
            name: ['Mary Doe']
          }));
        });

        return precondition;
      })
      .when('upserting first node with second node then modify the second node', precondition => {
        precondition.controller.edit(transaction => {
          transaction.upsert('_:person-1', () => {
            const secondNode = precondition.graph.queryByIdentifier('_:person-2');

            assert(secondNode);

            // Upsert should clone the custom property as the return value is a spread clone and not NodeImpl.
            return { ...secondNode, '@id': '_:person-1' };
          });

          transaction.upsert('_:person-2', node => {
            assert(node);
            assertPerson(node);
            assert(node.name);

            node.name[0] = 'Jane Doe';

            return node;
          });
        });
      })
      .then('first node custom property should not link to second node', precondition => {
        const node = precondition.graph.queryByIdentifier('_:person-1');

        assert(node);
        assertPerson(node);

        assert.deepEqual(node.name, ['Mary Doe']);
      });
  },
  NodeTest
);
