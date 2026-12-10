import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Graph, type GraphController, type GraphTransaction } from './Graph.ts';
import { type NodeIdentifier } from './schema/NodeIdentifier.ts';

const facility = { afterEach, beforeEach, describe, it };

type Precondition = { readonly controller: GraphController; readonly graph: Graph };

function createGraph(): Precondition {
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

/** Creates "_:c-1" with children "_:m-1" and "_:m-2", and "_:c-2" without children. */
function createGraphWithConversation(): Precondition {
  const precondition = createGraph();

  precondition.controller.edit(({ insertNode }) => {
    const conversation1 = insertNode('_:c-1');

    conversation1['@type'].add('Conversation');
    conversation1.identifier = new Set(['urn:com-example:c-1']);

    insertNode('_:c-2')['@type'].add('Conversation');

    const message1 = insertNode('_:m-1');

    message1['@type'].add('Message');
    message1.identifier = new Set(['urn:com-example:m-1']);
    message1.isPartOf = new Set(['_:c-1']);

    const message2 = insertNode('_:m-2');

    message2['@type'].add('Message');
    message2.isPartOf = new Set(['_:c-1']);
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

function partsOf(graph: Graph, identifier: NodeIdentifier, key: 'hasPart' | 'isPartOf'): NodeIdentifier[] | undefined {
  const partSet = graph.queryByIdentifier(identifier)?.[key];

  return partSet && Array.from(partSet).sort();
}

function sortedIdentifiers(identifiers: ReadonlySet<string>): string[] {
  return Array.from(identifiers).sort();
}

scenario(
  'auto-inverse when inserting a child',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('it is read', () => {})

      .then('parent should have children in "hasPart"', ({ graph }) =>
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1', '_:m-2'])
      )
      .and('children should have parent in "isPartOf"', ({ graph }) => {
        expect(partsOf(graph, '_:m-1', 'isPartOf')).toEqual(['_:c-1']);
        expect(partsOf(graph, '_:m-2', 'isPartOf')).toEqual(['_:c-1']);
      })
      .and('"hasPart" should be a Set of "@id"', ({ graph }) =>
        expect(graph.queryByIdentifier('_:c-1')?.hasPart).toBeInstanceOf(Set)
      )
      .and('other parent should not have "hasPart"', ({ graph }) =>
        expect(graph.queryByIdentifier('_:c-2')).not.toHaveProperty('hasPart')
      )

      .when('a child is inserted', ({ controller, graph }) => {
        let hasPartInsideEdit: NodeIdentifier[] | undefined;

        const affected = controller.edit(({ insertNode }) => {
          const message3 = insertNode('_:m-3');

          message3['@type'].add('Message');
          message3.isPartOf = new Set(['_:c-1']);

          hasPartInsideEdit = partsOf(graph, '_:c-1', 'hasPart');
        });

        return { affected, hasPartInsideEdit };
      })

      .then('parent should have the new child immediately', (_, { hasPartInsideEdit }) =>
        expect(hasPartInsideEdit).toEqual(['_:m-1', '_:m-2', '_:m-3'])
      )
      .and('parent should have the new child', ({ graph }) =>
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1', '_:m-2', '_:m-3'])
      )
      .and('affected node identifiers should include parent', (_, { affected }) =>
        expect(sortedIdentifiers(affected)).toEqual(['_:c-1', '_:m-3', 'urn:com-example:c-1'])
      );
  },
  facility
);

scenario(
  'auto-inverse when parent modifies "hasPart" in-place',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('parent adds a child in-place', ({ controller, graph }) => {
        let isPartOfInsideEdit: NodeIdentifier[] | undefined;

        const affected = controller.edit(() => {
          const conversation2 = graph.queryByIdentifier('_:c-2')!;

          conversation2.hasPart ??= new Set();
          conversation2.hasPart.add('_:m-1');

          isPartOfInsideEdit = partsOf(graph, '_:m-1', 'isPartOf');
        });

        return { affected, isPartOfInsideEdit };
      })

      .then('child should have both parents immediately', (_, { isPartOfInsideEdit }) =>
        expect(isPartOfInsideEdit).toEqual(['_:c-1', '_:c-2'])
      )
      .and('child should have both parents', ({ graph }) =>
        expect(partsOf(graph, '_:m-1', 'isPartOf')).toEqual(['_:c-1', '_:c-2'])
      )
      .and('affected node identifiers should include child', (_, { affected }) =>
        expect(sortedIdentifiers(affected)).toEqual(['_:c-2', '_:m-1', 'urn:com-example:m-1'])
      )

      .when('parent deletes a child in-place', ({ controller, graph }) =>
        controller.edit(() => {
          graph.queryByIdentifier('_:c-1')!.hasPart!.delete('_:m-1');
        })
      )

      .then('parent should not have the child', ({ graph }) =>
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-2'])
      )
      .and('child should not have the parent', ({ graph }) =>
        expect(partsOf(graph, '_:m-1', 'isPartOf')).toEqual(['_:c-2'])
      )

      .when('parent clears "hasPart" in-place', ({ controller, graph }) =>
        controller.edit(() => {
          graph.queryByIdentifier('_:c-1')!.hasPart!.clear();
        })
      )

      .then('parent should not have "hasPart"', ({ graph }) =>
        expect(graph.queryByIdentifier('_:c-1')).not.toHaveProperty('hasPart')
      )
      .and('child should not have "isPartOf"', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-2')).not.toHaveProperty('isPartOf')
      );
  },
  facility
);

scenario(
  'auto-inverse when child replaces "isPartOf"',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('child moves to another parent with a new Set', ({ controller, graph }) => {
        const userlandSet = new Set<NodeIdentifier>(['_:c-2']);

        controller.edit(() => {
          graph.queryByIdentifier('_:m-1')!.isPartOf = userlandSet;
        });

        return { userlandSet };
      })

      .then('old parent should not have the child', ({ graph }) =>
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-2'])
      )
      .and('new parent should have the child', ({ graph }) =>
        expect(partsOf(graph, '_:c-2', 'hasPart')).toEqual(['_:m-1'])
      )
      .and('"isPartOf" should not be the Set from userland', ({ graph }, { userlandSet }) => {
        const node = graph.queryByIdentifier('_:m-1')!;

        expect(node.isPartOf).not.toBe(userlandSet);
        expect(() => node.isPartOf!.add('_:c-1')).toThrow();
      })

      .when('child removes "isPartOf"', ({ controller, graph }) =>
        controller.edit(() => {
          graph.queryByIdentifier('_:m-1')!.isPartOf = undefined;
        })
      )

      .then('parent should not have "hasPart"', ({ graph }) =>
        expect(graph.queryByIdentifier('_:c-2')).not.toHaveProperty('hasPart')
      )
      .and('child should not have "isPartOf"', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-1')).not.toHaveProperty('isPartOf')
      );
  },
  facility
);

scenario(
  'auto-inverse when deleting nodes',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('a child is deleted', ({ controller, graph }) => {
        let deleted: boolean | undefined;
        let hasPartInsideEdit: NodeIdentifier[] | undefined;

        const affected = controller.edit(({ deleteNode }) => {
          deleted = deleteNode('_:m-1');
          hasPartInsideEdit = partsOf(graph, '_:c-1', 'hasPart');
        });

        return { affected, deleted, hasPartInsideEdit };
      })

      .then('deleteNode() should return true', (_, { deleted }) => expect(deleted).toBe(true))
      .and('parent should not have the child immediately', (_, { hasPartInsideEdit }) =>
        expect(hasPartInsideEdit).toEqual(['_:m-2'])
      )
      .and('parent should not have the child', ({ graph }) =>
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-2'])
      )
      .and('affected node identifiers should include parent', (_, { affected }) =>
        expect(sortedIdentifiers(affected)).toEqual(['_:c-1', '_:m-1', 'urn:com-example:c-1', 'urn:com-example:m-1'])
      )

      .when('the parent is deleted', ({ controller }) =>
        controller.edit(({ deleteNode }) => {
          deleteNode('_:c-1');
        })
      )

      .then('child should not have "isPartOf"', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-2')).not.toHaveProperty('isPartOf')
      );
  },
  facility
);

scenario(
  'referencing a non-existent node',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('a child is moved to a non-existent parent', ({ controller, graph }) =>
        captureError(() =>
          controller.edit(() => {
            graph.queryByIdentifier('_:m-1')!.isPartOf = new Set(['_:c-404']);
          })
        )
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty(
          'message',
          'Node "_:c-404" referenced by "isPartOf" of node "_:m-1" does not exist'
        )
      )
      .and('should roll back the child', ({ graph }) => expect(partsOf(graph, '_:m-1', 'isPartOf')).toEqual(['_:c-1']))
      .and('should roll back the parent', ({ graph }) =>
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1', '_:m-2'])
      );
  },
  facility
);

scenario(
  'referencing a parent before it is inserted in the same transaction',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when.oneOf([
        [
          'a child is inserted with its parent before the parent is inserted',
          ({ controller }) => {
            let hasPartAfterInsert: NodeIdentifier[] | undefined;

            const error = captureError(() =>
              controller.edit(({ insertNode }) => {
                const message3 = insertNode('_:m-3');

                message3['@type'].add('Message');
                message3.isPartOf = new Set(['_:c-3']);

                const conversation3 = insertNode('_:c-3');

                conversation3['@type'].add('Conversation');

                hasPartAfterInsert = conversation3.hasPart && Array.from(conversation3.hasPart);
              })
            );

            return { error, hasPartAfterInsert };
          }
        ],
        [
          'a child references its parent in-place before the parent is inserted',
          ({ controller }) => {
            let hasPartAfterInsert: NodeIdentifier[] | undefined;

            const error = captureError(() =>
              controller.edit(({ insertNode }) => {
                const message3 = insertNode('_:m-3');

                message3['@type'].add('Message');
                message3.isPartOf ??= new Set();
                message3.isPartOf.add('_:c-3');

                const conversation3 = insertNode('_:c-3');

                conversation3['@type'].add('Conversation');

                hasPartAfterInsert = conversation3.hasPart && Array.from(conversation3.hasPart);
              })
            );

            return { error, hasPartAfterInsert };
          }
        ]
      ])

      .then('edit() should not throw as the parent is inserted before commit', (_, { error }) =>
        expect(error).toBeUndefined()
      )
      .and('should link the parent to the child immediately after insertNode()', (_, { hasPartAfterInsert }) =>
        expect(hasPartAfterInsert).toEqual(['_:m-3'])
      )
      .and('should insert the child', ({ graph }) => expect(partsOf(graph, '_:m-3', 'isPartOf')).toEqual(['_:c-3']))
      .and('should link the parent to the child', ({ graph }) =>
        expect(partsOf(graph, '_:c-3', 'hasPart')).toEqual(['_:m-3'])
      );
  },
  facility
);

scenario(
  'referencing a node which does not exist when the transaction is committed',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('a child references a parent which is never inserted', ({ controller, graph }) => {
        let writeError: unknown;

        const editError = captureError(() =>
          controller.edit(({ insertNode }) => {
            graph.queryByIdentifier('_:c-2')!['name'] = ['Second'];

            const message3 = insertNode('_:m-3');

            message3['@type'].add('Message');

            writeError = captureError(() => (message3.isPartOf = new Set(['_:c-3'])));
          })
        );

        return { editError, writeError };
      })

      .then('writing "isPartOf" should not throw', (_, { writeError }) => expect(writeError).toBeUndefined())
      .and('edit() should throw', (_, { editError }) =>
        expect(editError).toHaveProperty(
          'message',
          'Node "_:c-3" referenced by "isPartOf" of node "_:m-3" does not exist'
        )
      )
      .and('should not insert the child', ({ graph }) => expect(graph.queryByIdentifier('_:m-3')).toBeUndefined())
      .and('should restore other node', ({ graph }) =>
        expect(graph.queryByIdentifier('_:c-2')).not.toHaveProperty('name')
      );
  },
  facility
);

scenario(
  'referencing a node which is inserted and then deleted in the same transaction',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('a child references its parent before the parent is inserted and deleted', ({ controller }) =>
        captureError(() =>
          controller.edit(({ deleteNode, insertNode }) => {
            const message3 = insertNode('_:m-3');

            message3['@type'].add('Message');
            message3.isPartOf = new Set(['_:c-3']);

            insertNode('_:c-3')['@type'].add('Conversation');
            deleteNode('_:c-3');
          })
        )
      )

      // Same as inserting the parent first: deleting the parent unlinks it from the child.
      .then('should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should insert the child', ({ graph }) => expect(graph.queryByIdentifier('_:m-3')).toBeDefined())
      .and('should unlink the deleted parent from the child', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-3')).not.toHaveProperty('isPartOf')
      )
      .and('should not insert the parent', ({ graph }) => expect(graph.queryByIdentifier('_:c-3')).toBeUndefined());
  },
  facility
);

scenario(
  'inserting a parent again after the referenced parent is inserted and deleted',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when(
        'a child references a non-existent parent, the parent is inserted, deleted, then inserted again',
        ({ controller }) =>
          captureError(() =>
            controller.edit(({ deleteNode, insertNode }) => {
              const message3 = insertNode('_:m-3');

              message3['@type'].add('Message');
              message3.isPartOf = new Set(['_:c-3']);

              insertNode('_:c-3')['@type'].add('Conversation');
              deleteNode('_:c-3');
              insertNode('_:c-3')['@type'].add('Conversation');
            })
          )
      )

      .then('should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should not link the child to the new parent', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-3')).not.toHaveProperty('isPartOf')
      )
      .and('should not link the new parent to the child', ({ graph }) =>
        expect(graph.queryByIdentifier('_:c-3')).not.toHaveProperty('hasPart')
      );
  },
  facility
);

scenario(
  'claiming the identifier of a deleted part',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when(
        'a parent adds a child, the child is deleted, then the parent claims its "@id" as identifier',
        ({ controller, graph }) =>
          captureError(() =>
            controller.edit(({ deleteNode }) => {
              const conversation2 = graph.queryByIdentifier('_:c-2')!;

              conversation2.hasPart ??= new Set();
              conversation2.hasPart.add('_:m-1');

              deleteNode('_:m-1');

              conversation2.identifier ??= new Set();
              conversation2.identifier.add('_:m-1');
            })
          )
      )

      // The deleted child is unlinked by auto-inverse, the parent no longer references it.
      .then('should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should not have the deleted child', ({ graph }) =>
        expect(partsOf(graph, '_:c-2', 'hasPart')).toBeUndefined()
      )
      .and('should be queryable by the new identifier', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-1')).toHaveProperty('@id', '_:c-2')
      );
  },
  facility
);

scenario(
  'referencing a non-existent node repeatedly before inserting it',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('the same reference is added and removed multiple times, then the parent is inserted', ({ controller }) =>
        captureError(() =>
          controller.edit(({ insertNode }) => {
            const message3 = insertNode('_:m-3');

            message3['@type'].add('Message');

            for (let index = 0; index < 3; index++) {
              message3.isPartOf ??= new Set();
              message3.isPartOf.add('_:c-3');

              // Removes the part, so it is added again in next iteration.
              index < 2 && message3.isPartOf.delete('_:c-3');
            }

            insertNode('_:c-3')['@type'].add('Conversation');
          })
        )
      )

      .then('edit() should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should link the child to the parent', ({ graph }) =>
        expect(partsOf(graph, '_:m-3', 'isPartOf')).toEqual(['_:c-3'])
      )
      .and('should link the parent to the child', ({ graph }) =>
        expect(partsOf(graph, '_:c-3', 'hasPart')).toEqual(['_:m-3'])
      );
  },
  facility
);

scenario(
  'removing a reference to a non-existent node before commit',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when.oneOf([
        [
          'the reference is removed',
          ({ controller, graph }) =>
            captureError(() =>
              controller.edit(() => {
                const message1 = graph.queryByIdentifier('_:m-1')!;

                message1.isPartOf!.add('_:c-404');
                message1.isPartOf!.delete('_:c-404');
              })
            )
        ],
        [
          'the referencing node is deleted',
          ({ controller, graph }) =>
            captureError(() =>
              controller.edit(({ deleteNode }) => {
                graph.queryByIdentifier('_:m-1')!.isPartOf!.add('_:c-404');
                deleteNode('_:m-1');
              })
            )
        ]
      ])

      .then('edit() should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should not reference the non-existent node', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-1')?.isPartOf?.has('_:c-404') ?? false).toBe(false)
      );
  },
  facility
);

scenario(
  'referencing non-existent nodes with identifiers containing separator-like characters',
  bdd => {
    bdd
      .given('a graph', createGraph)

      .when('2 different references would collide if concatenated, then their parents are inserted', ({ controller }) =>
        captureError(() =>
          controller.edit(({ insertNode }) => {
            const a = insertNode('_:a');
            const ab = insertNode('_:a _:b');

            a['@type'].add('Message');
            ab['@type'].add('Message');

            a.isPartOf = new Set(['_:b _:c']);
            ab.isPartOf = new Set(['_:c']);

            insertNode('_:b _:c')['@type'].add('Conversation');
            insertNode('_:c')['@type'].add('Conversation');
          })
        )
      )

      .then('should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should link the first parent', ({ graph }) => expect(partsOf(graph, '_:b _:c', 'hasPart')).toEqual(['_:a']))
      .and('should link the second parent', ({ graph }) =>
        expect(partsOf(graph, '_:c', 'hasPart')).toEqual(['_:a _:b'])
      );
  },
  facility
);

scenario(
  'deleting a referenced node in the same transaction',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('a child references another parent, then the parent is deleted', ({ controller, graph }) => {
        let isPartOfInsideEdit: NodeIdentifier[] | undefined;

        const error = captureError(() =>
          controller.edit(({ deleteNode }) => {
            graph.queryByIdentifier('_:m-1')!.isPartOf = new Set(['_:c-1', '_:c-2']);
            deleteNode('_:c-2');

            isPartOfInsideEdit = partsOf(graph, '_:m-1', 'isPartOf');
          })
        );

        return { error, isPartOfInsideEdit };
      })

      .then('should not throw', (_, { error }) => expect(error).toBeUndefined())
      .and('should unlink the deleted parent immediately', (_, { isPartOfInsideEdit }) =>
        expect(isPartOfInsideEdit).toEqual(['_:c-1'])
      )
      .and('should unlink the deleted parent', ({ graph }) =>
        expect(partsOf(graph, '_:m-1', 'isPartOf')).toEqual(['_:c-1'])
      );
  },
  facility
);

scenario(
  'referencing a node by "identifier"',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('a child references parent by "identifier"', ({ controller }) =>
        captureError(() =>
          controller.edit(({ insertNode }) => {
            const message3 = insertNode('_:m-3');

            message3['@type'].add('Message');
            message3.isPartOf = new Set(['urn:com-example:c-1']);
          })
        )
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty(
          'message',
          '"isPartOf" of node "_:m-3" must reference "@id" instead of "identifier" of "urn:com-example:c-1"'
        )
      )
      .and('should not insert the child', ({ graph }) => expect(graph.queryByIdentifier('_:m-3')).toBeUndefined())
      .and('should not link the parent to the child', ({ graph }) =>
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1', '_:m-2'])
      );
  },
  facility
);

scenario(
  'referencing an "identifier" which becomes "@id" of a new node',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when(
        'a child references an "identifier", the "identifier" is released, then a node with that "@id" is inserted',
        ({ controller, graph }) =>
          captureError(() =>
            controller.edit(({ insertNode }) => {
              const message3 = insertNode('_:m-3');

              message3['@type'].add('Message');
              message3.isPartOf = new Set(['urn:com-example:c-1']);

              graph.queryByIdentifier('_:c-1')!.identifier!.delete('urn:com-example:c-1');

              insertNode('urn:com-example:c-1')['@type'].add('Conversation');
            })
          )
      )

      .then('should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should link the child to the new node', ({ graph }) =>
        expect(partsOf(graph, '_:m-3', 'isPartOf')).toEqual(['urn:com-example:c-1'])
      )
      .and('should link the new node to the child', ({ graph }) =>
        expect(partsOf(graph, 'urn:com-example:c-1', 'hasPart')).toEqual(['_:m-3'])
      )
      .and('should not link the original node to the child', ({ graph }) =>
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1', '_:m-2'])
      );
  },
  facility
);

scenario(
  'rolling back auto-inverse',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('relationships are modified and the transaction failed', ({ controller, graph }) =>
        captureError(() =>
          controller.edit(({ deleteNode }) => {
            graph.queryByIdentifier('_:c-1')!.hasPart!.delete('_:m-1');
            graph.queryByIdentifier('_:c-2')!.hasPart = new Set(['_:m-1', '_:m-2']);
            deleteNode('_:m-2');

            throw new Error('Artificial error');
          })
        )
      )

      .then('should throw', (_, error) => expect(error).toHaveProperty('message', 'Artificial error'))
      .and('should restore parents', ({ graph }) => {
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1', '_:m-2']);
        expect(graph.queryByIdentifier('_:c-2')).not.toHaveProperty('hasPart');
      })
      .and('should restore children', ({ graph }) => {
        expect(partsOf(graph, '_:m-1', 'isPartOf')).toEqual(['_:c-1']);
        expect(partsOf(graph, '_:m-2', 'isPartOf')).toEqual(['_:c-1']);
      })

      .when('the parent is modified again', ({ controller, graph }) =>
        controller.edit(() => {
          graph.queryByIdentifier('_:c-1')!.hasPart!.delete('_:m-2');
        })
      )

      .then('should work as usual', ({ graph }) => {
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1']);
        expect(graph.queryByIdentifier('_:m-2')).not.toHaveProperty('isPartOf');
      });
  },
  facility
);

scenario(
  'modifying part set outside of edit()',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('"hasPart" is modified outside of edit()', ({ graph }) =>
        captureError(() => graph.queryByIdentifier('_:c-1')!.hasPart!.delete('_:m-1'))
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty('message', 'Node can only be modified inside edit()')
      )
      .and('should not modify', ({ graph }) => expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1', '_:m-2']))

      .when('"hasPart" queried before edit() is modified inside edit()', ({ controller, graph }) => {
        const hasPart = graph.queryByIdentifier('_:c-1')!.hasPart!;

        return captureError(() =>
          controller.edit(() => {
            hasPart.delete('_:m-1');
          })
        );
      })

      .then('should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should modify', ({ graph }) => expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-2']))
      .and('should auto-inverse', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-1')).not.toHaveProperty('isPartOf')
      );
  },
  facility
);

scenario(
  'adding an invalid identifier to part set',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('an invalid identifier is added', ({ controller, graph }) =>
        captureError(() =>
          controller.edit(() => {
            graph.queryByIdentifier('_:c-1')!.hasPart!.add('invalid' as NodeIdentifier);
          })
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))
      .and('should not modify', ({ graph }) => expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1', '_:m-2']))

      .when('replaced with a Set containing an invalid identifier', ({ controller, graph }) =>
        captureError(() =>
          controller.edit(() => {
            graph.queryByIdentifier('_:c-1')!.hasPart = new Set(['invalid' as NodeIdentifier]);
          })
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not modify', ({ graph }) => expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1', '_:m-2']))

      .when('the error is caught inside the transactor', ({ controller, graph }) => {
        let hasPartAfterError: NodeIdentifier[] | undefined;
        let writeError: unknown;

        const editError = captureError(() =>
          controller.edit(() => {
            writeError = captureError(() =>
              graph.queryByIdentifier('_:c-1')!.hasPart!.add('invalid' as NodeIdentifier)
            );

            hasPartAfterError = partsOf(graph, '_:c-1', 'hasPart');
          })
        );

        return { editError, hasPartAfterError, writeError };
      })

      .then('the write should throw immediately', (_, { writeError }) => expect(writeError).toBeInstanceOf(TypeError))
      .and('should not modify immediately', (_, { hasPartAfterError }) =>
        expect(hasPartAfterError).toEqual(['_:m-1', '_:m-2'])
      )
      .and('edit() should not throw', (_, { editError }) => expect(editError).toBeUndefined());
  },
  facility
);

scenario(
  'committing after a write error is caught',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('a write error is caught inside the transaction', ({ controller, graph }) => {
        let writeError: unknown;

        const editError = captureError(() =>
          controller.edit(() => {
            const conversation1 = graph.queryByIdentifier('_:c-1')!;

            conversation1.hasPart!.delete('_:m-1');

            writeError = captureError(() => (conversation1['name'] = [function invalid() {}]));
          })
        );

        return { editError, writeError };
      })

      .then('the write should throw', (_, { writeError }) => expect(writeError).toBeInstanceOf(Error))
      .and('edit() should not throw', (_, { editError }) => expect(editError).toBeUndefined())
      .and('should keep changes made before the error', ({ graph }) =>
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-2'])
      )
      .and('should auto-inverse changes made before the error', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-1')).not.toHaveProperty('isPartOf')
      )
      .and('should not write the invalid value', ({ graph }) =>
        expect(graph.queryByIdentifier('_:c-1')).not.toHaveProperty('name')
      );
  },
  facility
);

scenario(
  'conflicting "identifier" is asserted when edit() ends',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when.oneOf([
        [
          'the conflict is not fixed',
          ({ controller, graph }) => {
            let writeError: unknown;

            const editError = captureError(() =>
              controller.edit(() => {
                graph.queryByIdentifier('_:c-2')!['name'] = ['Second'];

                const conversation1 = graph.queryByIdentifier('_:c-1')!;

                conversation1['name'] = ['First'];

                // Conflict: used as "@id" by another node.
                writeError = captureError(() => conversation1.identifier!.add('_:c-2'));
              })
            );

            return { editError, fixed: false, writeError };
          }
        ],
        [
          'the conflict is fixed in the same transaction',
          ({ controller, graph }) => {
            let writeError: unknown;

            const editError = captureError(() =>
              controller.edit(() => {
                graph.queryByIdentifier('_:c-2')!['name'] = ['Second'];

                const conversation1 = graph.queryByIdentifier('_:c-1')!;

                conversation1['name'] = ['First'];

                // Conflict: used as "@id" by another node.
                writeError = captureError(() => conversation1.identifier!.add('_:c-2'));

                conversation1.identifier!.delete('_:c-2');
              })
            );

            return { editError, fixed: true, writeError };
          }
        ]
      ])

      .then('the write should not throw', (_, { writeError }) => expect(writeError).toBeUndefined())
      .and('edit() should throw only if not fixed', (_, { editError, fixed }) =>
        fixed
          ? expect(editError).toBeUndefined()
          : expect(editError).toHaveProperty(
              'message',
              '"identifier" of "_:c-2" is already used as "@id" by another node'
            )
      )
      .and('should commit or restore the conflicting node', ({ graph }, { fixed }) => {
        fixed
          ? expect(graph.queryByIdentifier('_:c-1')).toHaveProperty('name', ['First'])
          : expect(graph.queryByIdentifier('_:c-1')).not.toHaveProperty('name');

        expect(Array.from(graph.queryByIdentifier('_:c-1')!.identifier!)).toEqual(['urn:com-example:c-1']);
      })
      .and('should commit or restore other node', ({ graph }, { fixed }) =>
        fixed
          ? expect(graph.queryByIdentifier('_:c-2')).toHaveProperty('name', ['Second'])
          : expect(graph.queryByIdentifier('_:c-2')).not.toHaveProperty('name')
      );
  },
  facility
);

scenario(
  'calling deleteNode() after a failed insertNode() is caught',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('deleteNode() is called after a failed insertNode() is caught', ({ controller }) => {
        let deleteError: unknown;
        let insertError: unknown;

        const editError = captureError(() =>
          controller.edit(({ deleteNode, insertNode }) => {
            insertError = captureError(() => insertNode('_:c-1'));
            deleteError = captureError(() => deleteNode('_:m-1'));
          })
        );

        return { deleteError, editError, insertError };
      })

      .then('insertNode() should throw', (_, { insertError }) =>
        expect(insertError).toHaveProperty('message', '"@id" of "_:c-1" is already used by another node')
      )
      .and('deleteNode() should not throw', (_, { deleteError }) => expect(deleteError).toBeUndefined())
      .and('edit() should not throw', (_, { editError }) => expect(editError).toBeUndefined())
      .and('should delete', ({ graph }) => expect(graph.queryByIdentifier('_:m-1')).toBeUndefined())
      .and('should unlink the deleted child', ({ graph }) =>
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-2'])
      );
  },
  facility
);

scenario(
  'calling transaction functions outside of the transactor',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('deleteNode() is called after edit() ended', ({ controller }) => {
        let leakedTransaction: GraphTransaction | undefined;

        controller.edit(transaction => {
          leakedTransaction = transaction;
        });

        return captureError(() => leakedTransaction!.deleteNode('_:m-1'));
      })

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not delete', ({ graph }) => expect(graph.queryByIdentifier('_:m-1')).toBeDefined())
      .and('should not unlink the child', ({ graph }) =>
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1', '_:m-2'])
      )

      .when('edit() is called inside edit()', ({ controller }) =>
        captureError(() => controller.edit(() => controller.edit(() => {})))
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error));
  },
  facility
);

scenario(
  'catching the error of calling edit() inside edit()',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('the error of calling edit() inside edit() is caught', ({ controller, graph }) =>
        captureError(() =>
          controller.edit(({ deleteNode }) => {
            graph.queryByIdentifier('_:c-1')!['name'] = ['Modified'];

            captureError(() => controller.edit(({ deleteNode }) => deleteNode('_:m-1')));

            // The error is caught, the transaction should continue.
            deleteNode('_:m-2');
          })
        )
      )

      .then('should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should commit the modification', ({ graph }) =>
        expect(graph.queryByIdentifier('_:c-1')).toHaveProperty('name', ['Modified'])
      )
      .and('should not delete inside the nested edit()', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-1')).toBeDefined()
      )
      .and('should delete after the nested edit()', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-2')).toBeUndefined()
      )
      .and('should unlink the deleted child', ({ graph }) =>
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1'])
      );
  },
  facility
);
