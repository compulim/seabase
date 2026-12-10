import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Graph, type GraphController } from './Graph.ts';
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

  precondition.controller.edit(transaction => {
    transaction.upsert('_:c-1', () => ({
      '@id': '_:c-1',
      '@type': new Set(['Conversation']),
      identifier: new Set(['urn:com-example:c-1'])
    }));
    transaction.upsert('_:c-2', () => ({ '@id': '_:c-2', '@type': new Set(['Conversation']) }));
    transaction.upsert('_:m-1', () => ({
      '@id': '_:m-1',
      '@type': new Set(['Message']),
      identifier: new Set(['urn:com-example:m-1']),
      isPartOf: new Set(['_:c-1'])
    }));
    transaction.upsert('_:m-2', () => ({
      '@id': '_:m-2',
      '@type': new Set(['Message']),
      isPartOf: new Set(['_:c-1'])
    }));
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

      .when('a child is inserted', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:m-3', () => ({
            '@id': '_:m-3',
            '@type': new Set(['Message']),
            isPartOf: new Set(['_:c-1'])
          }))
        )
      )

      .then('parent should have the new child', ({ graph }) =>
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1', '_:m-2', '_:m-3'])
      )
      .and('affected node identifiers should include parent', (_, affected) =>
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

      .when('parent adds a child in-place', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:c-2', node => {
            node?.hasPart?.add('_:m-1');

            return { ...node!, hasPart: node?.hasPart ?? new Set(['_:m-1']) };
          })
        )
      )

      .then('child should have both parents', ({ graph }) =>
        expect(partsOf(graph, '_:m-1', 'isPartOf')).toEqual(['_:c-1', '_:c-2'])
      )
      .and('affected node identifiers should include child', (_, affected) =>
        expect(sortedIdentifiers(affected)).toEqual(['_:c-2', '_:m-1', 'urn:com-example:m-1'])
      )

      .when('parent deletes a child in-place', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:c-1', node => {
            node!.hasPart!.delete('_:m-1');

            return node!;
          })
        )
      )

      .then('parent should not have the child', ({ graph }) =>
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-2'])
      )
      .and('child should not have the parent', ({ graph }) =>
        expect(partsOf(graph, '_:m-1', 'isPartOf')).toEqual(['_:c-2'])
      )

      .when('parent clears "hasPart" in-place', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:c-1', node => {
            node!.hasPart!.clear();

            return node!;
          })
        )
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

      .when('child moves to another parent with a new Set', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:m-1', node => ({ ...node!, isPartOf: new Set(['_:c-2']) }))
        )
      )

      .then('old parent should not have the child', ({ graph }) =>
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-2'])
      )
      .and('new parent should have the child', ({ graph }) =>
        expect(partsOf(graph, '_:c-2', 'hasPart')).toEqual(['_:m-1'])
      )
      .and('"isPartOf" should not be the Set from userland', ({ graph }) => {
        const node = graph.queryByIdentifier('_:m-1')!;

        expect(() => node.isPartOf!.add('_:c-1')).toThrow();
      })

      .when('child removes "isPartOf"', ({ controller }) =>
        controller.edit(transaction => transaction.upsert('_:m-1', node => ({ ...node!, isPartOf: undefined })))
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

      .when('a child is deleted', ({ controller }) => controller.edit(transaction => transaction.delete('_:m-1')))

      .then('parent should not have the child', ({ graph }) =>
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-2'])
      )
      .and('affected node identifiers should include parent', (_, affected) =>
        expect(sortedIdentifiers(affected)).toEqual(['_:c-1', '_:m-1', 'urn:com-example:c-1', 'urn:com-example:m-1'])
      )

      .when('the parent is deleted', ({ controller }) => controller.edit(transaction => transaction.delete('_:c-1')))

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

      .when('a child is moved to a non-existent parent', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:m-1', node => ({ ...node!, isPartOf: new Set(['_:c-404']) }))
          )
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
          ({ controller }) =>
            captureError(() =>
              controller.edit(transaction => {
                transaction.upsert('_:m-3', () => ({
                  '@id': '_:m-3',
                  '@type': new Set(['Message']),
                  isPartOf: new Set(['_:c-3'])
                }));
                transaction.upsert('_:c-3', () => ({ '@id': '_:c-3', '@type': new Set(['Conversation']) }));
              })
            )
        ],
        [
          'a child references its parent in-place before the parent is inserted',
          ({ controller }) =>
            captureError(() =>
              controller.edit(transaction => {
                transaction.upsert('_:m-3', () => ({ '@id': '_:m-3', '@type': new Set(['Message']) }));
                transaction.upsert('_:m-3', node => {
                  node!.isPartOf ??= new Set();
                  node!.isPartOf.add('_:c-3');

                  return node!;
                });
                transaction.upsert('_:c-3', () => ({ '@id': '_:c-3', '@type': new Set(['Conversation']) }));
              })
            )
        ]
      ])

      .then('edit() should not throw as the parent is inserted before commit', (_, error) =>
        expect(error).toBeUndefined()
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

      .when('a child references a parent which is never inserted', ({ controller }) => {
        let upsertError: unknown;

        const editError = captureError(() =>
          controller.edit(transaction => {
            transaction.upsert('_:c-2', node => ({ ...node!, name: ['Second'] }));

            upsertError = captureError(() =>
              transaction.upsert('_:m-3', () => ({
                '@id': '_:m-3',
                '@type': new Set(['Message']),
                isPartOf: new Set(['_:c-3'])
              }))
            );
          })
        );

        return { editError, upsertError };
      })

      .then('upsert() should not throw', (_, { upsertError }) => expect(upsertError).toBeUndefined())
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
          controller.edit(transaction => {
            transaction.upsert('_:m-3', () => ({
              '@id': '_:m-3',
              '@type': new Set(['Message']),
              isPartOf: new Set(['_:c-3'])
            }));
            transaction.upsert('_:c-3', () => ({ '@id': '_:c-3', '@type': new Set(['Conversation']) }));
            transaction.delete('_:c-3');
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
            controller.edit(transaction => {
              transaction.upsert('_:m-3', () => ({
                '@id': '_:m-3',
                '@type': new Set(['Message']),
                isPartOf: new Set(['_:c-3'])
              }));
              transaction.upsert('_:c-3', () => ({ '@id': '_:c-3', '@type': new Set(['Conversation']) }));
              transaction.delete('_:c-3');
              transaction.upsert('_:c-3', () => ({ '@id': '_:c-3', '@type': new Set(['Conversation']) }));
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
        ({ controller }) =>
          captureError(() =>
            controller.edit(transaction => {
              transaction.upsert('_:c-2', node => {
                node!.hasPart ??= new Set();
                node!.hasPart.add('_:m-1');

                return node!;
              });

              transaction.delete('_:m-1');

              transaction.upsert('_:c-2', node => {
                node!.identifier ??= new Set();
                node!.identifier.add('_:m-1');

                return node!;
              });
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
          controller.edit(transaction => {
            transaction.upsert('_:m-3', () => ({ '@id': '_:m-3', '@type': new Set(['Message']) }));

            for (let index = 0; index < 3; index++) {
              transaction.upsert('_:m-3', node => {
                node!.isPartOf ??= new Set();
                node!.isPartOf.add('_:c-3');

                return node!;
              });

              // Removes the part, so it is added again in next iteration.
              index < 2 &&
                transaction.upsert('_:m-3', node => {
                  node!.isPartOf!.delete('_:c-3');

                  return node!;
                });
            }

            transaction.upsert('_:c-3', () => ({ '@id': '_:c-3', '@type': new Set(['Conversation']) }));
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
          ({ controller }) =>
            captureError(() =>
              controller.edit(transaction => {
                transaction.upsert('_:m-1', node => {
                  node!.isPartOf!.add('_:c-404');

                  return node!;
                });
                transaction.upsert('_:m-1', node => {
                  node!.isPartOf!.delete('_:c-404');

                  return node!;
                });
              })
            )
        ],
        [
          'the referencing node is deleted',
          ({ controller }) =>
            captureError(() =>
              controller.edit(transaction => {
                transaction.upsert('_:m-1', node => {
                  node!.isPartOf!.add('_:c-404');

                  return node!;
                });
                transaction.delete('_:m-1');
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
          controller.edit(transaction => {
            transaction.upsert('_:a', () => ({ '@id': '_:a', '@type': new Set(['Message']) }));
            transaction.upsert('_:a _:b', () => ({ '@id': '_:a _:b', '@type': new Set(['Message']) }));

            transaction.upsert('_:a', node => {
              node!.isPartOf = new Set(['_:b _:c']);

              return node!;
            });
            transaction.upsert('_:a _:b', node => {
              node!.isPartOf = new Set(['_:c']);

              return node!;
            });

            transaction.upsert('_:b _:c', () => ({ '@id': '_:b _:c', '@type': new Set(['Conversation']) }));
            transaction.upsert('_:c', () => ({ '@id': '_:c', '@type': new Set(['Conversation']) }));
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

      .when('a child references another parent, then the parent is deleted', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction => {
            transaction.upsert('_:m-1', node => ({ ...node!, isPartOf: new Set(['_:c-1', '_:c-2']) }));
            transaction.delete('_:c-2');
          })
        )
      )

      .then('should not throw', (_, error) => expect(error).toBeUndefined())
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
          controller.edit(transaction =>
            transaction.upsert('_:m-3', () => ({
              '@id': '_:m-3',
              '@type': new Set(['Message']),
              isPartOf: new Set(['urn:com-example:c-1'])
            }))
          )
        )
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty(
          'message',
          '"isPartOf" of node "_:m-3" must reference "@id" instead of "identifier" of "urn:com-example:c-1"'
        )
      )
      .and('should not insert the child', ({ graph }) => expect(graph.queryByIdentifier('_:m-3')).toBeUndefined());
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
        ({ controller }) =>
          captureError(() =>
            controller.edit(transaction => {
              transaction.upsert('_:m-3', () => ({
                '@id': '_:m-3',
                '@type': new Set(['Message']),
                isPartOf: new Set(['urn:com-example:c-1'])
              }));
              transaction.upsert('_:c-1', node => {
                node!.identifier!.delete('urn:com-example:c-1');

                return node!;
              });
              transaction.upsert('urn:com-example:c-1', () => ({
                '@id': 'urn:com-example:c-1',
                '@type': new Set(['Conversation'])
              }));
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

      .when('relationships are modified and the transaction failed', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction => {
            transaction.upsert('_:c-1', node => {
              node!.hasPart!.delete('_:m-1');

              return node!;
            });
            transaction.upsert('_:c-2', node => ({ ...node!, hasPart: new Set(['_:m-1', '_:m-2']) }));
            transaction.delete('_:m-2');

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

      .when('the parent is modified again', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:c-1', node => {
            node!.hasPart!.delete('_:m-2');

            return node!;
          })
        )
      )

      .then('should work as usual', ({ graph }) => {
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1']);
        expect(graph.queryByIdentifier('_:m-2')).not.toHaveProperty('isPartOf');
      });
  },
  facility
);

scenario(
  'modifying part set outside of updater',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('"hasPart" is modified outside of edit()', ({ graph }) =>
        captureError(() => graph.queryByIdentifier('_:c-1')!.hasPart!.delete('_:m-1'))
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not modify', ({ graph }) => expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1', '_:m-2']))

      .when('"hasPart" of another node is modified inside an updater', ({ controller, graph }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:c-2', node => {
              graph.queryByIdentifier('_:c-1')!.hasPart!.delete('_:m-1');

              return node!;
            })
          )
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not modify', ({ graph }) => expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1', '_:m-2']));
  },
  facility
);

scenario(
  'adding an invalid identifier to part set',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('an invalid identifier is added', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:c-1', node => {
              node!.hasPart!.add('invalid' as NodeIdentifier);

              return node!;
            })
          )
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))
      .and('should not modify', ({ graph }) => expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1', '_:m-2']))

      .when('replaced with a Set containing an invalid identifier', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:c-1', node => ({ ...node!, hasPart: new Set(['invalid' as NodeIdentifier]) }))
          )
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not modify', ({ graph }) => expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1', '_:m-2']));
  },
  facility
);

scenario(
  'committing after an updater error is caught',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('an updater error is caught inside the transaction', ({ controller }) => {
        let upsertError: unknown;

        const editError = captureError(() =>
          controller.edit(transaction => {
            try {
              transaction.upsert('_:c-1', node => {
                node!.hasPart!.delete('_:m-1');

                throw new Error('Artificial error');
              });
            } catch (error) {
              upsertError = error;
            }
          })
        );

        return { editError, upsertError };
      })

      .then('upsert() should throw the updater error', (_, { upsertError }) =>
        expect(upsertError).toHaveProperty('message', 'Artificial error')
      )
      .and('edit() should not throw', (_, { editError }) => expect(editError).toBeUndefined())
      .and('should keep changes made before the error', ({ graph }) =>
        expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-2'])
      )
      .and('should auto-inverse changes made before the error', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-1')).not.toHaveProperty('isPartOf')
      );
  },
  facility
);

scenario(
  'catching a conflict in upsert()',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when.oneOf([
        [
          'the conflict is not fixed',
          ({ controller }) => {
            let upsertError: unknown;

            const editError = captureError(() =>
              controller.edit(transaction => {
                transaction.upsert('_:c-2', node => ({ ...node!, name: ['Second'] }));

                try {
                  transaction.upsert('_:c-1', node => {
                    node!.name = ['First'];
                    node!.identifier!.add('_:c-2'); // Conflict: used as "@id" by another node.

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
          'the conflict is fixed in the same transaction',
          ({ controller }) => {
            let upsertError: unknown;

            const editError = captureError(() =>
              controller.edit(transaction => {
                transaction.upsert('_:c-2', node => ({ ...node!, name: ['Second'] }));

                try {
                  transaction.upsert('_:c-1', node => {
                    node!.name = ['First'];
                    node!.identifier!.add('_:c-2'); // Conflict: used as "@id" by another node.

                    return node!;
                  });
                } catch (error) {
                  upsertError = error;
                }

                transaction.upsert('_:c-1', node => {
                  node!.identifier!.delete('_:c-2');

                  return node!;
                });
              })
            );

            return { editError, fixed: true, upsertError };
          }
        ]
      ])

      .then('upsert() should throw', (_, { upsertError }) =>
        expect(upsertError).toHaveProperty(
          'message',
          '"identifier" of "_:c-2" is already used as "@id" by another node'
        )
      )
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
  'calling delete() after a failed upsert() is caught',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('delete() is called after a failed upsert() is caught', ({ controller }) => {
        let deleteError: unknown;

        captureError(() =>
          controller.edit(transaction => {
            try {
              transaction.upsert('_:c-1', () => {
                throw new Error('Artificial error');
              });
            } catch {}

            try {
              transaction.delete('_:m-1');
            } catch (error) {
              deleteError = error;
            }
          })
        );

        return deleteError;
      })

      .then('delete() should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should delete', ({ graph }) => expect(graph.queryByIdentifier('_:m-1')).toBeUndefined());
  },
  facility
);

scenario(
  'calling upsert() inside an updater',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('upsert() is called inside an updater', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:c-1', node => {
              transaction.delete('_:m-1');

              return node!;
            })
          )
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not delete', ({ graph }) => expect(graph.queryByIdentifier('_:m-1')).toBeDefined())

      .when('edit() is called inside edit()', ({ controller }) =>
        captureError(() => controller.edit(() => controller.edit(() => {})))
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error));
  },
  facility
);

scenario(
  'catching the error of calling upsert() inside an updater',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('the error of calling upsert() inside an updater is caught', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction => {
            transaction.upsert('_:c-1', node => {
              captureError(() => transaction.delete('_:m-1'));

              return { ...node!, name: ['Modified'] };
            });

            // The error is caught, the transaction should continue.
            transaction.delete('_:m-2');
          })
        )
      )

      .then('should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should commit the upsert', ({ graph }) =>
        expect(graph.queryByIdentifier('_:c-1')).toHaveProperty('name', ['Modified'])
      )
      .and('should not delete inside the updater', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-1')).toBeDefined()
      )
      .and('should delete after the updater', ({ graph }) => expect(graph.queryByIdentifier('_:m-2')).toBeUndefined());
  },
  facility
);
