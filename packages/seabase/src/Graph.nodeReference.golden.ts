/// <reference types="node" />

import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import * as NodeTest from 'node:test';
import { Graph, type GraphController } from './Graph.ts';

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

function captureError(fn: () => void): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }

  return undefined;
}

/** A graph with "_:message-1" referencing "_:person-1" via "sender". */
function createGraphWithReference(): { readonly graph: Graph; readonly controller: GraphController } {
  const { controller, graph } = createGraph();

  controller.edit(({ insertNode }) => {
    const person = insertNode('_:person-1');

    person['@type'] = new Set(['Person']);

    const message = insertNode('_:message-1');

    message['@type'] = new Set(['Message']);
    message['sender'] = [{ '@id': '_:person-1' }];
  });

  return { controller, graph };
}

scenario(
  'Simple: node reference to an existing node',
  bdd => {
    bdd
      .given('a graph', createGraph)
      .when('a message referencing a person is inserted', ({ controller }) =>
        controller.edit(({ insertNode }) => {
          const person = insertNode('_:person-1');

          person['@type'] = new Set(['Person']);

          const message = insertNode('_:message-1');

          message['@type'] = new Set(['Message']);
          message['sender'] = [{ '@id': '_:person-1' }];
        })
      )
      .then('message should reference the person', ({ graph }) =>
        assert.deepEqual(graph.queryByIdentifier('_:message-1')!['sender'], [{ '@id': '_:person-1' }])
      );
  },
  NodeTest
);

scenario(
  'Cross reference: nodes referencing each other',
  bdd => {
    bdd
      .given('a graph', createGraph)
      .when('a person and a message referencing each other are inserted', ({ controller }) =>
        controller.edit(({ insertNode }) => {
          const person = insertNode('_:person-1');

          person['@type'] = new Set(['Person']);
          // Referencing a node which is inserted later in the same edit().
          person['subjectOf'] = [{ '@id': '_:message-1' }];

          const message = insertNode('_:message-1');

          message['@type'] = new Set(['Message']);
          message['sender'] = [{ '@id': '_:person-1' }];
        })
      )
      .then('message should reference the person', ({ graph }) =>
        assert.deepEqual(graph.queryByIdentifier('_:message-1')!['sender'], [{ '@id': '_:person-1' }])
      )
      .and('person should reference the message', ({ graph }) =>
        assert.deepEqual(graph.queryByIdentifier('_:person-1')!['subjectOf'], [{ '@id': '_:message-1' }])
      );
  },
  NodeTest
);

scenario(
  'Non-existent node: referencing a node which does not exist',
  bdd => {
    bdd
      .given('a graph', createGraph)
      .when('a message referencing a non-existent person is inserted', ({ controller }) =>
        captureError(() =>
          controller.edit(({ insertNode }) => {
            const message = insertNode('_:message-1');

            message['@type'] = new Set(['Message']);
            message['sender'] = [{ '@id': '_:person-1' }];
          })
        )
      )
      .then('edit() should throw', (_, editError) =>
        assert.throws(
          () => {
            throw editError;
          },
          { message: 'Node "_:person-1" referenced by "sender" of node "_:message-1" does not exist' }
        )
      )
      .and('should not have the message', ({ graph }) =>
        assert.equal(graph.queryByIdentifier('_:message-1'), undefined)
      );
  },
  NodeTest
);

scenario(
  'Non-existent node: referencing a node by "identifier" instead of "@id"',
  bdd => {
    bdd
      .given('a graph', createGraph)
      .when('a message referencing a person by "identifier" is inserted', ({ controller }) =>
        captureError(() =>
          controller.edit(({ insertNode }) => {
            const person = insertNode('_:person-1');

            person['@type'] = new Set(['Person']);
            person.identifier = new Set(['urn:com-example:person-1']);

            const message = insertNode('_:message-1');

            message['@type'] = new Set(['Message']);
            message['sender'] = [{ '@id': 'urn:com-example:person-1' }];
          })
        )
      )
      .then('edit() should throw', (_, editError) =>
        assert.throws(
          () => {
            throw editError;
          },
          {
            message:
              '"sender" of node "_:message-1" must reference "@id" instead of "identifier" of "urn:com-example:person-1"'
          }
        )
      );
  },
  NodeTest
);

scenario(
  'Mixing of custom property value type is allowed',
  bdd => {
    bdd
      .given('a graph', createGraph)
      .when('a message with mixed value types is inserted', ({ controller }) =>
        controller.edit(({ insertNode }) => {
          const person = insertNode('_:person-1');

          person['@type'] = new Set(['Person']);

          const message = insertNode('_:message-1');

          message['@type'] = new Set(['Message']);
          message['sender'] = [{ '@id': '_:person-1' }, 'John Doe', 1, true];
        })
      )
      .then('should keep all values', ({ graph }) =>
        assert.deepEqual(graph.queryByIdentifier('_:message-1')!['sender'], [
          { '@id': '_:person-1' },
          'John Doe',
          1,
          true
        ])
      );
  },
  NodeTest
);

scenario(
  'Node reference written via array methods',
  bdd => {
    bdd
      .given('a graph with a message referencing a person', createGraphWithReference)
      .when('another person is referenced via push()', ({ controller, graph }) =>
        controller.edit(({ insertNode }) => {
          insertNode('_:person-2')['@type'] = new Set(['Person']);

          (graph.queryByIdentifier('_:message-1')!['sender'] as unknown[]).push({ '@id': '_:person-2' });
        })
      )
      .then('should reference both persons', ({ graph }) =>
        assert.deepEqual(graph.queryByIdentifier('_:message-1')!['sender'], [
          { '@id': '_:person-1' },
          { '@id': '_:person-2' }
        ])
      )
      .when('a non-existent node is referenced via index', ({ controller, graph }) =>
        captureError(() =>
          controller.edit(() => {
            (graph.queryByIdentifier('_:message-1')!['sender'] as unknown[])[0] = { '@id': '_:person-3' };
          })
        )
      )
      .then('edit() should throw', (_, editError) =>
        assert.throws(
          () => {
            throw editError;
          },
          { message: 'Node "_:person-3" referenced by "sender" of node "_:message-1" does not exist' }
        )
      )
      .and('should restore the reference', ({ graph }) =>
        assert.deepEqual(graph.queryByIdentifier('_:message-1')!['sender'], [
          { '@id': '_:person-1' },
          { '@id': '_:person-2' }
        ])
      );
  },
  NodeTest
);

scenario(
  'Node reference should be copied',
  bdd => {
    bdd
      .given('a graph', createGraph)
      .when('a node reference is written and modified afterward', ({ controller }) => {
        const reference = { '@id': '_:person-1' };

        controller.edit(({ insertNode }) => {
          insertNode('_:person-1')['@type'] = new Set(['Person']);

          const message = insertNode('_:message-1');

          message['@type'] = new Set(['Message']);
          message['sender'] = [reference];

          reference['@id'] = '_:person-2';
        });
      })
      .then('should keep the original reference', ({ graph }) =>
        assert.deepEqual(graph.queryByIdentifier('_:message-1')!['sender'], [{ '@id': '_:person-1' }])
      )
      .and('the reference should be frozen', ({ graph }) =>
        assert.equal(Object.isFrozen((graph.queryByIdentifier('_:message-1')!['sender'] as unknown[])[0]), true)
      );
  },
  NodeTest
);

scenario(
  'Removing node reference will not auto-delete on another side',
  bdd => {
    bdd
      .given('a graph with a message referencing a person', createGraphWithReference)
      .when('the person is deleted', ({ controller }) =>
        captureError(() =>
          controller.edit(({ deleteNode }) => {
            deleteNode('_:person-1');
          })
        )
      )
      .then('edit() should throw', (_, editError) =>
        assert.throws(
          () => {
            throw editError;
          },
          { message: 'Node "_:person-1" referenced by "sender" of node "_:message-1" does not exist' }
        )
      )
      .and('should keep the person', ({ graph }) =>
        assert.equal(graph.queryByIdentifier('_:person-1')?.['@id'], '_:person-1')
      )
      .and('should keep the reference', ({ graph }) =>
        assert.deepEqual(graph.queryByIdentifier('_:message-1')!['sender'], [{ '@id': '_:person-1' }])
      );
  },
  NodeTest
);

scenario(
  'Deleting both the referencing and referenced nodes',
  bdd => {
    bdd
      .given('a graph with a message referencing a person', createGraphWithReference)
      .when('both nodes are deleted', ({ controller }) =>
        controller.edit(({ deleteNode }) => {
          deleteNode('_:person-1');
          deleteNode('_:message-1');
        })
      )
      .then('should delete both nodes', ({ graph }) => {
        assert.equal(graph.queryByIdentifier('_:message-1'), undefined);
        assert.equal(graph.queryByIdentifier('_:person-1'), undefined);
      })
      .when('the person is inserted again and deleted without the message', ({ controller }) => {
        controller.edit(({ insertNode }) => {
          insertNode('_:person-1')['@type'] = new Set(['Person']);
        });

        controller.edit(({ deleteNode }) => {
          deleteNode('_:person-1');
        });
      })
      .then('should not be referenced by the deleted message', ({ graph }) =>
        assert.equal(graph.queryByIdentifier('_:person-1'), undefined)
      );
  },
  NodeTest
);

scenario(
  'Deleting and inserting the referenced node in the same edit()',
  bdd => {
    bdd
      .given('a graph with a message referencing a person', createGraphWithReference)
      .when('the person is deleted and inserted again', ({ controller }) =>
        controller.edit(({ deleteNode, insertNode }) => {
          deleteNode('_:person-1');
          insertNode('_:person-1')['@type'] = new Set(['Person']);
        })
      )
      .then('message should reference the new person', ({ graph }) =>
        assert.deepEqual(graph.queryByIdentifier('_:message-1')!['sender'], [{ '@id': '_:person-1' }])
      );
  },
  NodeTest
);

scenario(
  'Manual fix is required for edit() to succeed',
  bdd => {
    bdd
      .given('a graph with a message referencing a person', createGraphWithReference)
      .when('the person is deleted and the reference is removed', ({ controller, graph }) =>
        controller.edit(({ deleteNode }) => {
          deleteNode('_:person-1');

          graph.queryByIdentifier('_:message-1')!['sender'] = undefined;
        })
      )
      .then('should delete the person', ({ graph }) => assert.equal(graph.queryByIdentifier('_:person-1'), undefined))
      .and('should remove the reference', ({ graph }) =>
        assert.equal('sender' in graph.queryByIdentifier('_:message-1')!, false)
      );
  },
  NodeTest
);

scenario(
  'Throw on non-blank node',
  bdd => {
    bdd
      .given('a graph', createGraph)
      .when('invalid node references are written', ({ controller }) => {
        const errors: unknown[] = [];
        let sender: unknown;

        controller.edit(({ insertNode }) => {
          insertNode('_:person-1')['@type'] = new Set(['Person']);

          const message = insertNode('_:message-1');

          message['@type'] = new Set(['Message']);

          for (const value of [
            { '@id': '_:person-1', '@type': 'Person' },
            { '@id': '_:person-1', name: ['John Doe'] },
            { '@id': '_:person-1', hasPart: [] },
            { identifier: new Set(['_:person-1']) },
            { '@id': 'person-1' },
            null
          ]) {
            errors.push(captureError(() => (message['sender'] = [value])));
          }

          message['sender'] = [];

          errors.push(
            captureError(() => (message['sender'] as unknown[]).push({ '@id': '_:person-1', '@type': 'Person' }))
          );

          sender = message['sender'];
        });

        return { errors, sender };
      })
      .then('should throw on every assignment', (_, { errors }) => {
        assert.equal(errors.length, 7);

        for (const error of errors.slice(0, -1)) {
          assert.throws(
            () => {
              throw error;
            },
            { message: 'Value of "sender" must be an array of boolean, number, string, or node reference' }
          );
        }

        assert.throws(
          () => {
            throw errors.at(-1);
          },
          { message: 'Element of "sender" must be a boolean, number, string, or node reference' }
        );
      })
      .and('should not push the value', (_, { sender }) => assert.equal((sender as unknown[]).length, 0));
  },
  NodeTest
);

scenario(
  'Throw on self-reference',
  bdd => {
    bdd
      .given('a graph', createGraph)
      .when('a node references itself', ({ controller }) => {
        const errors: unknown[] = [];
        let hasChildren: boolean | undefined;

        controller.edit(({ insertNode }) => {
          const person = insertNode('_:person-1');

          person['@type'] = new Set(['Person']);

          errors.push(captureError(() => (person['children'] = [{ '@id': '_:person-1' }])));

          hasChildren = 'children' in person;

          person['children'] = [];

          errors.push(captureError(() => (person['children'] as unknown[]).push({ '@id': '_:person-1' })));
        });

        return { errors, hasChildren };
      })
      .then('should throw on every write', (_, { errors }) => {
        assert.equal(errors.length, 2);

        for (const error of errors) {
          assert.throws(
            () => {
              throw error;
            },
            { message: '"children" property must not reference "@id" of this node' }
          );
        }
      })
      .and('should not assign the value', (_, { hasChildren }) => assert.equal(hasChildren, false));
  },
  NodeTest
);
