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
      .when('inserting a node with "@id" of an existing node', ({ controller }) =>
        captureError(() =>
          controller.edit(({ insertNode }) =>
            assert.throws(() => insertNode('_:message-1'), {
              message: '"@id" of "_:message-1" is already used by another node'
            })
          )
        )
      )
      .then('edit() should succeed because the error was caught', (_, editError) => assert.equal(editError, undefined));
  },
  NodeTest
);

scenario(
  'insertNode() with "@id" used as an alias should not throw until edit() ends',
  bdd => {
    const withAlias = bdd
      .given('a graph with a conversation', createConversationGraph)
      .and('a message with an alias', precondition => {
        precondition.controller.edit(() => {
          precondition.graph.queryByIdentifier('_:message-1')!.identifier = new Set(['_:this-is-identifier-not-at-id']);
        });

        return precondition;
      });

    withAlias
      .when('a node is inserted with "@id" of the alias, and the alias is given up', ({ controller, graph }) => {
        let queriedInsideEdit: Node | undefined;
        let queryErrorBeforeGiveUp: unknown;

        controller.edit(({ insertNode }) => {
          const node = insertNode('_:this-is-identifier-not-at-id');

          node['@type'].add('Message');

          // Ambiguous: held as "@id" by the inserted node and as "identifier" by the message.
          queryErrorBeforeGiveUp = captureError(() => graph.queryByIdentifier('_:this-is-identifier-not-at-id'));

          // Give way by renaming the alias.
          graph.queryByIdentifier('_:message-1')!.identifier = new Set(['_:another-identifier']);

          queriedInsideEdit = graph.queryByIdentifier('_:this-is-identifier-not-at-id');
        });

        return { queriedInsideEdit, queryErrorBeforeGiveUp };
      })
      .then('query before giving up the alias should throw', (_, { queryErrorBeforeGiveUp }) =>
        assert.throws(
          () => {
            throw queryErrorBeforeGiveUp;
          },
          { message: '"@id" of "_:this-is-identifier-not-at-id" is used by other nodes as "identifier": _:message-1' }
        )
      )
      .and('should query the inserted node inside edit() after giving up the alias', (_, { queriedInsideEdit }) =>
        assert.equal(queriedInsideEdit?.['@id'], '_:this-is-identifier-not-at-id')
      )
      .and('should query the inserted node after edit()', ({ graph }, { queriedInsideEdit }) =>
        assert.equal(graph.queryByIdentifier('_:this-is-identifier-not-at-id'), queriedInsideEdit)
      )
      .and('should query the message by the new alias', ({ graph }) =>
        assert.equal(graph.queryByIdentifier('_:another-identifier')!['@id'], '_:message-1')
      );

    withAlias
      .when('a node is inserted with "@id" of the alias, but the alias is not given up', ({ controller }) => {
        let runUntilHere = false;

        const editError = captureError(() =>
          controller.edit(({ insertNode }) => {
            insertNode('_:this-is-identifier-not-at-id')['@type'].add('Message');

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
          { message: '"@id" of "_:this-is-identifier-not-at-id" is used by other nodes as "identifier": _:message-1' }
        )
      )
      .and('should query the message by the alias', ({ graph }) =>
        assert.equal(graph.queryByIdentifier('_:this-is-identifier-not-at-id')!['@id'], '_:message-1')
      );
  },
  NodeTest
);

scenario(
  'insertNode() with "@id" of an alias briefly touched by another node should fail when edit() ends',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .and('a message with an alias', precondition => {
        precondition.controller.edit(() => {
          precondition.graph.queryByIdentifier('_:message-1')!.identifier = new Set(['_:x']);
        });

        return precondition;
      })
      .when(
        'another message adds and removes the alias, then a node is inserted with "@id" of the alias',
        ({ controller, graph }) =>
          captureError(() =>
            controller.edit(({ insertNode }) => {
              const message2 = graph.queryByIdentifier('_:message-2')!;

              message2.identifier = new Set(['_:x']);
              message2.identifier.delete('_:x');

              insertNode('_:x')['@type'].add('Message');
            })
          )
      )
      .then('edit() should throw', (_, editError) =>
        assert.throws(
          () => {
            throw editError;
          },
          { message: '"@id" of "_:x" is used by other nodes as "identifier": _:message-1' }
        )
      )
      .and('should not have the inserted node', ({ graph }) =>
        assert.equal(graph.queryByIdentifier('_:x')?.['@id'], '_:message-1')
      );
  },
  NodeTest
);

scenario(
  'invalid property value should throw immediately and should not be assigned',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .when('invalid values are written', ({ controller, graph }) => {
        let hasSomeValue: boolean | undefined;
        let someOtherValue: unknown;

        controller.edit(() => {
          const message2 = graph.queryByIdentifier('_:message-2')!;

          assert.throws(() => (message2['someValue'] = function invalid() {}), {
            message: 'Value of "someValue" must be an array of boolean, number, string, or node reference'
          });

          hasSomeValue = 'someValue' in message2;

          message2['someOtherValue'] = [];
          someOtherValue = message2['someOtherValue'];

          assert.throws(() => (someOtherValue as unknown[]).push(function invalid() {}), {
            message: 'Element of "someOtherValue" must be a boolean, number, string, or node reference'
          });
        });

        return { hasSomeValue, someOtherValue };
      })
      .then('should not assign the value', (_, { hasSomeValue }) => assert.equal(hasSomeValue, false))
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
        let queryError: unknown;
        let runUntilHere = false;

        const editError = captureError(() =>
          controller.edit(() => {
            graph.queryByIdentifier('_:message-2')!.identifier = new Set(['_:message-1']);

            runUntilHere = true;

            queryError = captureError(() => graph.queryByIdentifier('_:message-1'));
          })
        );

        return { editError, queryError, runUntilHere };
      })
      .then('should not throw immediately', (_, { runUntilHere }) => assert.equal(runUntilHere, true))
      .and('query inside edit() should throw', (_, { queryError }) =>
        assert.throws(
          () => {
            throw queryError;
          },
          { message: '"@id" of "_:message-1" is used by other nodes as "identifier": _:message-2' }
        )
      )
      .and('edit() should throw', (_, { editError }) =>
        assert.throws(
          () => {
            throw editError;
          },
          { message: '"@id" of "_:message-1" is used by other nodes as "identifier": _:message-2' }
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
  'alias transferred inside edit() should be queryable and deletable inside edit()',
  bdd => {
    const withTransferredAlias = bdd
      .given('a graph with a conversation', createConversationGraph)
      .and('a message with an alias', precondition => {
        precondition.controller.edit(() => {
          precondition.graph.queryByIdentifier('_:message-1')!.identifier = new Set(['urn:message:a']);
        });

        return precondition;
      });

    withTransferredAlias
      .when(
        'the alias is claimed by another message, then released by the original message',
        ({ controller, graph }) => {
          let queriedInsideEdit: Node | undefined;

          controller.edit(() => {
            graph.queryByIdentifier('_:message-2')!.identifier = new Set(['urn:message:a']);
            graph.queryByIdentifier('_:message-1')!.identifier!.delete('urn:message:a');

            queriedInsideEdit = graph.queryByIdentifier('urn:message:a');
          });

          return { queriedInsideEdit };
        }
      )
      .then('should query the new owner inside edit()', (_, { queriedInsideEdit }) =>
        assert.equal(queriedInsideEdit?.['@id'], '_:message-2')
      )
      .and('should query the new owner after edit()', ({ graph }) =>
        assert.equal(graph.queryByIdentifier('urn:message:a')?.['@id'], '_:message-2')
      );

    withTransferredAlias
      .when('the alias is transferred, then the node is deleted by the alias', ({ controller, graph }) => {
        let deleted: boolean | undefined;

        controller.edit(({ deleteNode }) => {
          graph.queryByIdentifier('_:message-2')!.identifier = new Set(['urn:message:a']);
          graph.queryByIdentifier('_:message-1')!.identifier!.delete('urn:message:a');

          deleted = deleteNode('urn:message:a');
        });

        return { deleted };
      })
      .then('deleteNode() should return true', (_, { deleted }) => assert.equal(deleted, true))
      .and('should delete the new owner', ({ graph }) =>
        assert.equal(graph.queryByIdentifier('_:message-2'), undefined)
      )
      .and('should keep the original owner', ({ graph }) =>
        assert.equal(graph.queryByIdentifier('_:message-1')?.['@id'], '_:message-1')
      )
      .and('alias should be gone', ({ graph }) => assert.equal(graph.queryByIdentifier('urn:message:a'), undefined));

    withTransferredAlias
      .when('the alias is transferred, then edit() throws', ({ controller, graph }) =>
        captureError(() =>
          controller.edit(() => {
            graph.queryByIdentifier('_:message-2')!.identifier = new Set(['urn:message:a']);
            graph.queryByIdentifier('_:message-1')!.identifier!.delete('urn:message:a');

            throw new Error('artificial');
          })
        )
      )
      .then('edit() should throw', (_, editError) => assert.equal((editError as Error).message, 'artificial'))
      .and('should query the original owner by the alias', ({ graph }) =>
        assert.equal(graph.queryByIdentifier('urn:message:a')?.['@id'], '_:message-1')
      );
  },
  NodeTest
);

scenario(
  'alias used by multiple nodes inside edit() should throw on query',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .and('a message with an alias', precondition => {
        precondition.controller.edit(() => {
          precondition.graph.queryByIdentifier('_:message-1')!.identifier = new Set(['urn:message:a']);
        });

        return precondition;
      })
      .when('another message claims the alias without the original message releasing it', ({ controller, graph }) => {
        let queriedAfterRelease: Node | undefined;

        controller.edit(({ deleteNode }) => {
          graph.queryByIdentifier('_:message-2')!.identifier = new Set(['urn:message:a']);

          assert.throws(() => graph.queryByIdentifier('urn:message:a'), {
            message: '"identifier" of "urn:message:a" is used by multiple nodes: _:message-1, _:message-2'
          });

          assert.throws(() => deleteNode('urn:message:a'), {
            message: '"identifier" of "urn:message:a" is used by multiple nodes: _:message-1, _:message-2'
          });

          // Resolve the conflict.
          graph.queryByIdentifier('_:message-1')!.identifier!.delete('urn:message:a');

          queriedAfterRelease = graph.queryByIdentifier('urn:message:a');
        });

        return { queriedAfterRelease };
      })
      .then('should query the new owner after the conflict is resolved', (_, { queriedAfterRelease }) =>
        assert.equal(queriedAfterRelease?.['@id'], '_:message-2')
      )
      .and('should query the new owner after edit()', ({ graph }) =>
        assert.equal(graph.queryByIdentifier('urn:message:a')?.['@id'], '_:message-2')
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
        let identifier: unknown;

        const editError = captureError(() =>
          controller.edit(() => {
            const message2 = graph.queryByIdentifier('_:message-2')!;

            assert.throws(() => (message2.identifier = new Set(['_:message-2'])), {
              message: 'Value of "@id" must not appear in the "identifier" property'
            });

            identifier = message2.identifier;
          })
        );

        return { editError, identifier };
      })
      .then('should not assign the value', (_, { identifier }) => assert.equal(identifier, undefined))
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
  'arithmetic: node value derived from another node, across edit()',
  bdd => {
    bdd
      .given('a graph with a person and a book', () => {
        const precondition = createGraph();

        precondition.controller.edit(({ insertNode }) => {
          const person = insertNode('_:person-1');

          person['@type'].add('Person');
          person['gender'] = ['male'];
          person['name'] = ['John Doe'];

          const book = insertNode('_:book-1');

          book['@type'].add('Book');
        });

        return precondition;
      })
      .when('book name is derived from the person', ({ controller, graph }) =>
        controller.edit(() => {
          const person = graph.queryByIdentifier('_:person-1')!;
          const book = graph.queryByIdentifier('_:book-1')!;

          if ((person['gender'] as string[] | undefined)?.[0] === 'male') {
            book['name'] = [`A book about Mr. ${(person['name'] as string[])[0]}`];
          } else {
            book['name'] = [`A book about Ms. ${(person['name'] as string[])[0]}`];
          }
        })
      )
      .then('book name should be derived', ({ graph }) =>
        assert.deepEqual(graph.queryByIdentifier('_:book-1')!['name'], ['A book about Mr. John Doe'])
      )
      .when('person is modified in one edit(), and book name is derived in another edit()', ({ controller, graph }) => {
        controller.edit(() => {
          const person = graph.queryByIdentifier('_:person-1')!;

          person['gender'] = ['female'];
          person['name'] = ['Jane Doe'];
        });

        controller.edit(() => {
          const person = graph.queryByIdentifier('_:person-1')!;
          const book = graph.queryByIdentifier('_:book-1')!;

          if ((person['gender'] as string[] | undefined)?.[0] === 'male') {
            book['name'] = [`A book about Mr. ${(person['name'] as string[])[0]}`];
          } else {
            book['name'] = [`A book about Ms. ${(person['name'] as string[])[0]}`];
          }
        });
      })
      .then('book name should be derived from the modified person', ({ graph }) =>
        assert.deepEqual(graph.queryByIdentifier('_:book-1')!['name'], ['A book about Ms. Jane Doe'])
      );
  },
  NodeTest
);

scenario(
  'node should be locked outside of edit()',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .and('a message with a custom property', precondition => {
        precondition.controller.edit(() => {
          precondition.graph.queryByIdentifier('_:message-1')!['text'] = ['Hello'];
        });

        return precondition;
      })
      .when('node is queried outside of edit()', ({ graph }) => graph.queryByIdentifier('_:message-1')!)
      .then('assignment should throw', (_, message1) =>
        assert.throws(() => (message1['name'] = ['John Doe']), { message: 'Node can only be modified inside edit()' })
      )
      .and('add() should throw', (_, message1) =>
        assert.throws(() => message1['@type'].add('Thing'), { message: 'Node can only be modified inside edit()' })
      )
      .and('replacing custom property array should throw', (_, message1) =>
        assert.throws(() => (message1['text'] = ['Bye']), { message: 'Node can only be modified inside edit()' })
      )
      .and('in-place edit of custom property array should throw', (_, message1) =>
        assert.throws(() => ((message1['text'] as string[])[0] = 'Bye'), {
          message: 'Node can only be modified inside edit()'
        })
      )
      .and('should not modify the node', (_, message1) => {
        assert.throws(() => (message1['name'] = ['John Doe']));
        assert.throws(() => message1['@type'].add('Thing'));
        assert.throws(() => (message1['text'] = ['Bye']));
        assert.throws(() => ((message1['text'] as string[])[0] = 'Bye'));

        assert.deepEqual(Array.from(message1['@type']), ['Message']);
        assert.deepEqual(message1['text'], ['Hello']);
        assert.equal('name' in message1, false);
      });
  },
  NodeTest
);

scenario(
  'cross edit() border: node queried before edit(), carried inside edit() and modified',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .and('a node queried before edit()', precondition => ({
        ...precondition,
        message1: precondition.graph.queryByIdentifier('_:message-1')!
      }))
      .when('the node is modified inside edit()', ({ controller, message1 }) =>
        controller.edit(() => {
          message1['name'] = ['Hello'];
        })
      )
      .then('should return affected identifiers', (_, affected) =>
        assert.deepEqual(Array.from(affected), ['_:message-1'])
      )
      .and('the node should be modified', ({ message1 }) => assert.deepEqual(message1['name'], ['Hello']))
      .and('graph should return the same instance', ({ graph, message1 }) =>
        assert.equal(graph.queryByIdentifier('_:message-1'), message1)
      );
  },
  NodeTest
);

scenario(
  'cross edit() border: node queried during edit(), carried outside edit() for property getter',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .when('the node is queried and modified inside edit()', ({ controller, graph }) => {
        let message1: Node | undefined;

        controller.edit(() => {
          message1 = graph.queryByIdentifier('_:message-1')!;
          message1['name'] = ['Hello'];
        });

        return message1!;
      })
      .then('the node should be readable outside edit()', (_, message1) => {
        assert.equal(message1['@id'], '_:message-1');
        assert.deepEqual(Array.from(message1['@type']), ['Message']);
        assert.deepEqual(Array.from(message1.isPartOf!), ['_:conversation']);
        assert.deepEqual(message1['name'], ['Hello']);
      })
      .and('the node should not be writable outside edit()', (_, message1) =>
        assert.throws(() => (message1['name'] = ['World']), { message: 'Node can only be modified inside edit()' })
      )
      .and('graph should return the same instance', ({ graph }, message1) =>
        assert.equal(graph.queryByIdentifier('_:message-1'), message1)
      );
  },
  NodeTest
);

scenario(
  'cross edit() border: node carried across 2 edit()',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .when('the node is inserted in an edit() and modified in another edit()', ({ controller }) => {
        let message3: Node | undefined;

        controller.edit(({ insertNode }) => {
          message3 = insertNode('_:message-3');
          message3['@type'].add('Message');
          message3['name'] = ['First'];
        });

        controller.edit(() => {
          message3!['name'] = [...(message3!['name'] as string[]), 'Second'];
          message3!.isPartOf = new Set(['_:conversation']);
        });

        return message3!;
      })
      .then('the node should have changes from both edit()', (_, message3) =>
        assert.deepEqual(message3['name'], ['First', 'Second'])
      )
      .and('the node should be auto-inversed', ({ graph }) =>
        assert.deepEqual(Array.from(graph.queryByIdentifier('_:conversation')!.hasPart!).sort(), [
          '_:message-1',
          '_:message-2',
          '_:message-3'
        ])
      )
      .and('graph should return the same instance', ({ graph }, message3) =>
        assert.equal(graph.queryByIdentifier('_:message-3'), message3)
      );
  },
  NodeTest
);

scenario(
  'cross edit() border: node queried before edit(), deleted inside edit(), should throw on any property access',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .and('a node queried before edit()', precondition => ({
        ...precondition,
        message1: precondition.graph.queryByIdentifier('_:message-1')!
      }))
      .when('the node is deleted', ({ controller, message1 }) =>
        controller.edit(({ deleteNode }) => {
          deleteNode('_:message-1');

          assert.throws(() => message1['@type'], { message: 'Node "_:message-1" has been deleted' });
        })
      )
      .then('should throw on getter', ({ message1 }) =>
        assert.throws(() => message1['@id'], { message: 'Node "_:message-1" has been deleted' })
      )
      .and('should throw on "in" operator', ({ message1 }) =>
        assert.throws(() => 'name' in message1, { message: 'Node "_:message-1" has been deleted' })
      )
      .and('should throw on Object.keys()', ({ message1 }) =>
        assert.throws(() => Object.keys(message1), { message: 'Node "_:message-1" has been deleted' })
      );
  },
  NodeTest
);

scenario(
  'cross edit() border: node queried before edit(), deleted and reinserted in same edit()',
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

        return reinserted!;
      })
      .then('original node should throw on any property access', ({ message1 }) =>
        assert.throws(() => message1['@type'], { message: 'Node "_:message-1" has been deleted' })
      )
      .and('graph should return the reinserted node', ({ graph }, reinserted) =>
        assert.equal(graph.queryByIdentifier('_:message-1'), reinserted)
      )
      .and('reinserted node should not be part of the conversation', ({ graph }, reinserted) => {
        assert.equal(reinserted.isPartOf, undefined);
        assert.deepEqual(Array.from(graph.queryByIdentifier('_:conversation')!.hasPart!), ['_:message-2']);
      });
  },
  NodeTest
);

scenario(
  'cross edit() border: node queried before edit(), deleted and reinserted in different edit()',
  bdd => {
    bdd
      .given('a graph with a conversation', createConversationGraph)
      .and('a node queried before edit()', precondition => ({
        ...precondition,
        message1: precondition.graph.queryByIdentifier('_:message-1')!
      }))
      .when('the node is deleted in an edit() and reinserted in another edit()', ({ controller }) => {
        let reinserted: Node | undefined;

        controller.edit(({ deleteNode }) => {
          deleteNode('_:message-1');
        });

        controller.edit(({ insertNode }) => {
          reinserted = insertNode('_:message-1');
          reinserted['@type'].add('Message');
        });

        return reinserted!;
      })
      .then('original node should throw on any property access', ({ message1 }) =>
        assert.throws(() => message1['@type'], { message: 'Node "_:message-1" has been deleted' })
      )
      .and('graph should return the reinserted node', ({ graph }, reinserted) =>
        assert.equal(graph.queryByIdentifier('_:message-1'), reinserted)
      )
      .and('reinserted node should not be the original node', ({ message1 }, reinserted) =>
        assert.notEqual(reinserted, message1)
      );
  },
  NodeTest
);

scenario(
  'cross edit() border: node queried before edit(), deleted in a failed edit(), should be revived',
  bdd => {
    const queried = bdd
      .given('a graph with a conversation', createConversationGraph)
      .and('a node queried before edit()', precondition => ({
        ...precondition,
        message1: precondition.graph.queryByIdentifier('_:message-1')!
      }));

    queried
      .when('the node is deleted in a failing edit()', ({ controller }) =>
        captureError(() =>
          controller.edit(({ deleteNode, insertNode }) => {
            deleteNode('_:message-1');

            // "@type" is empty, edit() should fail.
            insertNode('_:message-3');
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
      .and('original node should be revived with all properties restored', ({ message1 }) => {
        assert.deepEqual(Array.from(message1['@type']), ['Message']);
        assert.deepEqual(Array.from(message1.isPartOf!), ['_:conversation']);
      })
      .and('graph should return the original node', ({ graph, message1 }) =>
        assert.equal(graph.queryByIdentifier('_:message-1'), message1)
      );

    queried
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
      .and('original node should be revived with all properties restored', ({ message1 }) => {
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
      .when('insertNode() is leaked outside of edit()', ({ controller }) => {
        let leakedInsertNode: ((atId: `_:${string}`) => Node) | undefined;

        controller.edit(({ insertNode }) => {
          leakedInsertNode = insertNode;
        });

        return leakedInsertNode!;
      })
      .then('calling insertNode() should throw', (_, leakedInsertNode) =>
        assert.throws(() => leakedInsertNode('_:message-1'), { message: 'Transaction has already ended' })
      );
  },
  NodeTest
);
