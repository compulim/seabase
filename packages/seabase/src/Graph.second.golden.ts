/// <reference types="node" />

import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import * as NodeTest from 'node:test';
import { Graph, type GraphController } from './Graph.ts';
import { type Node } from './Node.ts';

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

/** Graph with a conversation and 2 messages, linked as parts. */
function createConversationGraph(): { readonly graph: Graph; readonly controller: GraphController } {
  const precondition = createGraph();

  precondition.controller.edit(({ insertNode }) => {
    insertNode('_:conversation')['@type'].add('Conversation');

    const message1 = insertNode('_:message-1');

    message1['@type'].add('Message');
    message1.isPartOf = new Set(['_:conversation']);

    const message2 = insertNode('_:message-2');

    message2['@type'].add('Message');
    message2.isPartOf = new Set(['_:conversation']);
  });

  return precondition;
}

scenario(
  'insertNode() should insert immediately and parts should be auto-inversed immediately',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .when('a conversation and a message are inserted', ({ controller, graph }) => {
        let conversationHasPartInsideEdit: unknown[] | undefined;
        let queriedInsideEdit: Node | undefined;

        controller.edit(({ insertNode }) => {
          const conversation = insertNode('_:conversation');

          conversation['@type'].add('Conversation');

          queriedInsideEdit = graph.queryByIdentifier('_:conversation');

          const message1 = insertNode('_:message-1');

          message1['@type'].add('Message');
          message1.isPartOf = new Set();
          message1.isPartOf.add('_:conversation');

          conversationHasPartInsideEdit = Array.from(conversation.hasPart ?? []);
        });

        return { conversationHasPartInsideEdit, queriedInsideEdit };
      })
      .then('conversation should be queryable inside edit()', ({ graph }, { queriedInsideEdit }) =>
        assert.equal(queriedInsideEdit, graph.queryByIdentifier('_:conversation'))
      )
      .and('conversation should have message auto-inversed immediately', (_, { conversationHasPartInsideEdit }) =>
        assert.deepEqual(conversationHasPartInsideEdit, ['_:message-1'])
      )
      .and('conversation should have message after edit()', ({ graph }) =>
        assert.deepEqual(Array.from(graph.queryByIdentifier('_:conversation')!.hasPart!), ['_:message-1'])
      );
  },
  NodeTest
);

scenario(
  'insertNode() should resolve pending auto-inverse',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .when('conversation references a message before the message is inserted', ({ controller }) => {
        let isPartOfAfterInsert: unknown[] | undefined;

        controller.edit(({ insertNode }) => {
          const conversation = insertNode('_:conversation');

          conversation['@type'].add('Conversation');
          conversation.hasPart = new Set(['_:message-2']);

          const message2 = insertNode('_:message-2');

          message2['@type'].add('Message');

          isPartOfAfterInsert = Array.from(message2.isPartOf ?? []);
        });

        return { isPartOfAfterInsert };
      })
      .then('message should be auto-inversed after insertNode()', (_, { isPartOfAfterInsert }) =>
        assert.deepEqual(isPartOfAfterInsert, ['_:conversation'])
      )
      .and('message should be part of the conversation after edit()', ({ graph }) =>
        assert.deepEqual(Array.from(graph.queryByIdentifier('_:message-2')!.isPartOf!), ['_:conversation'])
      );
  },
  NodeTest
);

scenario(
  'insertNode() should throw immediately if "@id" is already used',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .when('inserting a node with "@id" of an existing node', ({ controller }) => {
        let insertError: unknown;

        const editError = captureError(() =>
          controller.edit(({ insertNode }) => {
            insertError = captureError(() => insertNode('_:message-1'));
          })
        );

        return { editError, insertError };
      })
      .then('insertNode() should throw', (_, { insertError }) =>
        assert.throws(
          () => {
            throw insertError;
          },
          { message: '"@id" of "_:message-1" is already used by another node' }
        )
      )
      .and('edit() should succeed', (_, { editError }) => assert.equal(editError, undefined));
  },
  NodeTest
);

scenario(
  'invalid property value should throw immediately and should not be assigned',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .when('invalid values are written', ({ controller, graph }) => {
        let assignError: unknown;
        let hasSomeValue: boolean | undefined;
        let pushError: unknown;
        let someOtherValue: unknown;

        controller.edit(() => {
          const message2 = graph.queryByIdentifier('_:message-2')!;

          assignError = captureError(() => (message2['someValue'] = function invalid() {}));
          hasSomeValue = 'someValue' in message2;

          message2['someOtherValue'] = [];
          someOtherValue = message2['someOtherValue'];

          pushError = captureError(() => (someOtherValue as unknown[]).push(function invalid() {}));
        });

        return { assignError, hasSomeValue, pushError, someOtherValue };
      })
      .then('assignment should throw', (_, { assignError }) => assert.ok(assignError instanceof Error))
      .and('should not assign the value', (_, { hasSomeValue }) => assert.equal(hasSomeValue, false))
      .and('push() should throw', (_, { pushError }) => assert.ok(pushError instanceof Error))
      .and('should not push the value', (_, { someOtherValue }) =>
        assert.equal((someOtherValue as unknown[]).length, 0)
      )
      .and('empty array should be removed after edit()', ({ graph }) =>
        assert.equal('someOtherValue' in graph.queryByIdentifier('_:message-2')!, false)
      );
  },
  NodeTest
);

scenario(
  'sparse custom property array should be compacted after edit()',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .when('sparse values are written', ({ controller, graph }) =>
        controller.edit(() => {
          const message2 = graph.queryByIdentifier('_:message-2')!;

          // eslint-disable-next-line no-sparse-arrays
          message2['someSparseValue'] = [, 1];
          message2['anotherSparseValue'] = ['a', 'b', 'c'];

          delete (message2['anotherSparseValue'] as unknown[])[1];
        })
      )
      .then('assigned sparse array should be compacted', ({ graph }) =>
        assert.deepEqual(graph.queryByIdentifier('_:message-2')!['someSparseValue'], [1])
      )
      .and('array with deleted element should be compacted', ({ graph }) =>
        assert.deepEqual(graph.queryByIdentifier('_:message-2')!['anotherSparseValue'], ['a', 'c'])
      );
  },
  NodeTest
);

scenario(
  'conflicting alias should fail when edit() ends',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .when('an alias conflicts with "@id" of another node', ({ controller, graph }) => {
        let runUntilHere = false;

        const editError = captureError(() =>
          controller.edit(() => {
            graph.queryByIdentifier('_:message-2')!.identifier = new Set(['_:message-1']);

            runUntilHere = true;
          })
        );

        return { editError, runUntilHere };
      })
      .then('should not throw immediately', (_, { runUntilHere }) => assert.equal(runUntilHere, true))
      .and('edit() should throw', (_, { editError }) =>
        assert.throws(
          () => {
            throw editError;
          },
          { message: '"identifier" of "_:message-1" is already used as "@id" by another node' }
        )
      )
      .and('alias should be restored', ({ graph }) =>
        assert.equal(graph.queryByIdentifier('_:message-2')!.identifier, undefined)
      );
  },
  NodeTest
);

scenario(
  'swapping aliases between nodes should succeed in any order',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .and('messages with aliases', precondition => {
        precondition.controller.edit(() => {
          precondition.graph.queryByIdentifier('_:message-1')!.identifier = new Set(['urn:message:a']);
          precondition.graph.queryByIdentifier('_:message-2')!.identifier = new Set(['urn:message:b']);
        });

        return precondition;
      })
      .when('aliases are swapped', ({ controller, graph }) =>
        controller.edit(() => {
          const message1 = graph.queryByIdentifier('_:message-1')!;
          const message2 = graph.queryByIdentifier('_:message-2')!;

          // Claim before release.
          message1.identifier = new Set(['urn:message:b']);
          message2.identifier = new Set(['urn:message:a']);
        })
      )
      .then('should query message 1 by new alias', ({ graph }) =>
        assert.equal(graph.queryByIdentifier('urn:message:b')!['@id'], '_:message-1')
      )
      .and('should query message 2 by new alias', ({ graph }) =>
        assert.equal(graph.queryByIdentifier('urn:message:a')!['@id'], '_:message-2')
      );
  },
  NodeTest
);

scenario(
  'identifier containing "@id" should throw immediately',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .when('identifier is set to "@id" of the node', ({ controller, graph }) => {
        let assignError: unknown;
        let identifier: unknown;

        const editError = captureError(() =>
          controller.edit(() => {
            const message2 = graph.queryByIdentifier('_:message-2')!;

            assignError = captureError(() => (message2.identifier = new Set(['_:message-2'])));
            identifier = message2.identifier;
          })
        );

        return { assignError, editError, identifier };
      })
      .then('assignment should throw', (_, { assignError }) =>
        assert.throws(
          () => {
            throw assignError;
          },
          { message: 'Value of "@id" must not appear in the "identifier" property' }
        )
      )
      .and('should not assign the value', (_, { identifier }) => assert.equal(identifier, undefined))
      .and('edit() should succeed because the error was caught', (_, { editError }) =>
        assert.equal(editError, undefined)
      );
  },
  NodeTest
);

scenario(
  'queryByIdentifier() inside edit() should return the same instance',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .when('a node is inserted and queried in the same edit()', ({ controller, graph }) => {
        let inserted: Node | undefined;
        let queried: Node | undefined;

        controller.edit(({ insertNode }) => {
          inserted = insertNode('_:message-1');
          inserted['@type'].add('Message');

          queried = graph.queryByIdentifier('_:message-1');
        });

        return { inserted, queried };
      })
      .then('should be the same instance', (_, { inserted, queried }) => assert.equal(queried, inserted))
      .and('should be the same instance after edit()', ({ graph }, { inserted }) =>
        assert.equal(graph.queryByIdentifier('_:message-1'), inserted)
      );
  },
  NodeTest
);

scenario(
  'unresolved pending auto-inverse should fail edit() and restore the whole graph',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .when('a part references a non-existent node', ({ controller, graph }) => {
        let runUntilHere = false;

        const editError = captureError(() =>
          controller.edit(({ insertNode }) => {
            // Should not throw immediately, just queued a pending auto-inverse.
            graph.queryByIdentifier('_:message-2')!.isPartOf!.add('_:another-conversation');

            // Add something legit to the graph.
            insertNode('_:message-3')['@type'].add('Message');

            runUntilHere = true;
          })
        );

        return { editError, runUntilHere };
      })
      .then('should run up to the end of edit()', (_, { runUntilHere }) => assert.equal(runUntilHere, true))
      .and('edit() should throw', (_, { editError }) =>
        assert.throws(
          () => {
            throw editError;
          },
          { message: 'Node "_:another-conversation" referenced by "isPartOf" of node "_:message-2" does not exist' }
        )
      )
      .and('inserted node should be restored', ({ graph }) =>
        assert.equal(graph.queryByIdentifier('_:message-3'), undefined)
      )
      .and('modified node should be restored', ({ graph }) =>
        assert.deepEqual(Array.from(graph.queryByIdentifier('_:message-2')!.isPartOf!), ['_:conversation'])
      );
  },
  NodeTest
);

scenario(
  'assigning undefined to "hasPart" should clear "isPartOf" of children',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .when('hasPart is set to undefined', ({ controller, graph }) => {
        let isPartOfInsideEdit: unknown[] | undefined;

        controller.edit(() => {
          graph.queryByIdentifier('_:conversation')!.hasPart = undefined;

          isPartOfInsideEdit = Array.from(graph.queryByIdentifier('_:message-1')!.isPartOf ?? []);
        });

        return { isPartOfInsideEdit };
      })
      .then('child should have isPartOf cleared immediately', (_, { isPartOfInsideEdit }) =>
        assert.deepEqual(isPartOfInsideEdit, [])
      )
      .and('child should have isPartOf removed after edit()', ({ graph }) =>
        assert.equal(graph.queryByIdentifier('_:message-1')!.isPartOf, undefined)
      )
      .and('conversation should have hasPart removed', ({ graph }) =>
        assert.equal(graph.queryByIdentifier('_:conversation')!.hasPart, undefined)
      );
  },
  NodeTest
);

scenario(
  'deleteNode() should delete immediately and auto-inverse',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .when('a message is deleted', ({ controller, graph }) => {
        let firstDelete: boolean | undefined;
        let hasPartInsideEdit: unknown[] | undefined;
        let queriedInsideEdit: Node | undefined;
        let secondDelete: boolean | undefined;

        controller.edit(({ deleteNode }) => {
          firstDelete = deleteNode('_:message-1');
          secondDelete = deleteNode('_:message-1');
          queriedInsideEdit = graph.queryByIdentifier('_:message-1');
          hasPartInsideEdit = Array.from(graph.queryByIdentifier('_:conversation')!.hasPart ?? []);
        });

        return { firstDelete, hasPartInsideEdit, queriedInsideEdit, secondDelete };
      })
      .then('first deleteNode() should return true', (_, { firstDelete }) => assert.equal(firstDelete, true))
      .and('second deleteNode() should return false', (_, { secondDelete }) => assert.equal(secondDelete, false))
      .and('should not be queryable immediately', (_, { queriedInsideEdit }) =>
        assert.equal(queriedInsideEdit, undefined)
      )
      .and('conversation should have message removed immediately', (_, { hasPartInsideEdit }) =>
        assert.deepEqual(hasPartInsideEdit, ['_:message-2'])
      )
      .and('conversation should have message removed after edit()', ({ graph }) =>
        assert.deepEqual(Array.from(graph.queryByIdentifier('_:conversation')!.hasPart!), ['_:message-2'])
      );
  },
  NodeTest
);

scenario(
  'deleting parent node should remove "isPartOf" of children',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .when('the conversation is deleted', ({ controller }) =>
        controller.edit(({ deleteNode }) => {
          deleteNode('_:conversation');
        })
      )
      .then('should return affected identifiers', (_, affected) =>
        assert.deepEqual(Array.from(affected).sort(), ['_:conversation', '_:message-1', '_:message-2'])
      )
      .and('children should have isPartOf removed', ({ graph }) => {
        assert.equal(graph.queryByIdentifier('_:message-1')!.isPartOf, undefined);
        assert.equal(graph.queryByIdentifier('_:message-2')!.isPartOf, undefined);
      });
  },
  NodeTest
);

scenario(
  'arithmetic across nodes and edits',
  bdd => {
    bdd
      .given('a graph with 2 counters', () => {
        const precondition = createGraph();
        let counter1: Node | undefined;
        let counter2: Node | undefined;

        precondition.controller.edit(({ insertNode }) => {
          counter1 = insertNode('_:counter-1');
          counter1['@type'].add('Counter');
          counter1['value'] = [1];

          counter2 = insertNode('_:counter-2');
          counter2['@type'].add('Counter');
          counter2['value'] = [10];
        });

        return { ...precondition, counter1: counter1!, counter2: counter2! };
      })
      .when('counters are summed across 2 edit()', ({ controller, counter1, counter2 }) => {
        for (let index = 0; index < 2; index++) {
          controller.edit(() => {
            (counter1['value'] as number[])[0]! += (counter2['value'] as number[])[0]!;
          });
        }
      })
      .then('node carried outside edit() should be readable', ({ counter1 }) =>
        assert.deepEqual(counter1['value'], [21])
      )
      .and('should be the same instance queried from the graph', ({ counter1, graph }) =>
        assert.equal(graph.queryByIdentifier('_:counter-1'), counter1)
      );
  },
  NodeTest
);

scenario(
  'node should be locked outside of edit()',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .when('node is modified outside of edit()', ({ graph }) => {
        const message1 = graph.queryByIdentifier('_:message-1')!;

        return {
          addError: captureError(() => message1['@type'].add('Thing')),
          assignError: captureError(() => (message1['name'] = ['John Doe']))
        };
      })
      .then('assignment should throw', (_, { assignError }) =>
        assert.throws(
          () => {
            throw assignError;
          },
          { message: 'Node can only be modified inside edit()' }
        )
      )
      .and('add() should throw', (_, { addError }) =>
        assert.throws(
          () => {
            throw addError;
          },
          { message: 'Node can only be modified inside edit()' }
        )
      )
      .and('should not modify the node', ({ graph }) => {
        const message1 = graph.queryByIdentifier('_:message-1')!;

        assert.deepEqual(Array.from(message1['@type']), ['Message']);
        assert.equal('name' in message1, false);
      });
  },
  NodeTest
);

scenario(
  'deleted node should throw on property access',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .and('a node queried before edit()', precondition => ({
        ...precondition,
        message1: precondition.graph.queryByIdentifier('_:message-1')!
      }))
      .when('the node is deleted', ({ controller, message1 }) => {
        let accessErrorInsideEdit: unknown;

        controller.edit(({ deleteNode }) => {
          deleteNode('_:message-1');

          accessErrorInsideEdit = captureError(() => message1['@type']);
        });

        return { accessErrorInsideEdit };
      })
      .then('should throw on access inside edit()', (_, { accessErrorInsideEdit }) =>
        assert.throws(
          () => {
            throw accessErrorInsideEdit;
          },
          { message: 'Node "_:message-1" has been deleted' }
        )
      )
      .and('should throw on access after edit()', ({ message1 }) =>
        assert.throws(() => message1['@id'], { message: 'Node "_:message-1" has been deleted' })
      )
      .and('should throw on "in" operator', ({ message1 }) =>
        assert.throws(() => 'name' in message1, { message: 'Node "_:message-1" has been deleted' })
      );
  },
  NodeTest
);

scenario(
  'deleted and reinserted node should be a new instance',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .and('a node queried before edit()', precondition => ({
        ...precondition,
        message1: precondition.graph.queryByIdentifier('_:message-1')!
      }))
      .when('the node is deleted and reinserted', ({ controller }) => {
        let reinserted: Node | undefined;

        controller.edit(({ deleteNode, insertNode }) => {
          deleteNode('_:message-1');

          reinserted = insertNode('_:message-1');
          reinserted['@type'].add('Message');
        });

        return { reinserted };
      })
      .then('original node should throw on access', ({ message1 }) =>
        assert.throws(() => message1['@type'], { message: 'Node "_:message-1" has been deleted' })
      )
      .and('graph should return the reinserted node', ({ graph }, { reinserted }) =>
        assert.equal(graph.queryByIdentifier('_:message-1'), reinserted)
      )
      .and('reinserted node should not be part of the conversation', ({ graph }) => {
        assert.equal(graph.queryByIdentifier('_:message-1')!.isPartOf, undefined);
        assert.deepEqual(Array.from(graph.queryByIdentifier('_:conversation')!.hasPart!), ['_:message-2']);
      });
  },
  NodeTest
);

scenario(
  'deleted node should be revived when edit() failed',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .and('a node queried before edit()', precondition => ({
        ...precondition,
        message1: precondition.graph.queryByIdentifier('_:message-1')!
      }))
      .when('the node is deleted and reinserted in a failing edit()', ({ controller }) =>
        captureError(() =>
          controller.edit(({ deleteNode, insertNode }) => {
            deleteNode('_:message-1');
            insertNode('_:message-1');

            // "@type" is empty, edit() should fail.
          })
        )
      )
      .then('edit() should throw', (_, editError) =>
        assert.throws(
          () => {
            throw editError;
          },
          { message: '"@type" must contain at least 1 value' }
        )
      )
      .and('original node should be revived', ({ message1 }) => {
        assert.deepEqual(Array.from(message1['@type']), ['Message']);
        assert.deepEqual(Array.from(message1.isPartOf!), ['_:conversation']);
      })
      .and('graph should return the original node', ({ graph, message1 }) =>
        assert.equal(graph.queryByIdentifier('_:message-1'), message1)
      )
      .and('conversation should be restored', ({ graph }) =>
        assert.deepEqual(Array.from(graph.queryByIdentifier('_:conversation')!.hasPart!).sort(), [
          '_:message-1',
          '_:message-2'
        ])
      );
  },
  NodeTest
);

scenario(
  'transaction should not work after edit() ends',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)
      .when('insertNode() is called after edit()', ({ controller }) => {
        let leakedInsertNode: ((atId: `_:${string}`) => Node) | undefined;

        controller.edit(({ insertNode }) => {
          leakedInsertNode = insertNode;
        });

        return captureError(() => leakedInsertNode!('_:message-1'));
      })
      .then('should throw', (_, error) =>
        assert.throws(
          () => {
            throw error;
          },
          { message: 'Transaction has already ended' }
        )
      );
  },
  NodeTest
);
