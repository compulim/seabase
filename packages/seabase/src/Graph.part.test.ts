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

      .then('parent should have an empty "hasPart"', ({ graph }) =>
        expect(graph.queryByIdentifier('_:c-1')).toHaveProperty('hasPart.size', 0)
      )
      .and('child should have an empty "isPartOf"', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-2')).toHaveProperty('isPartOf.size', 0)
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

      .then('parent should have an empty "hasPart"', ({ graph }) =>
        expect(graph.queryByIdentifier('_:c-2')).toHaveProperty('hasPart.size', 0)
      )
      .and('child should have an empty "isPartOf"', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-1')).toHaveProperty('isPartOf.size', 0)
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

      .then('child should have an empty "isPartOf"', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-2')).toHaveProperty('isPartOf.size', 0)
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
  'inserting a child before its parent in the same transaction',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('a child is inserted before its parent', ({ controller }) => {
        let upsertError: unknown;

        const editError = captureError(() =>
          controller.edit(transaction => {
            try {
              transaction.upsert('_:m-3', () => ({
                '@id': '_:m-3',
                '@type': new Set(['Message']),
                isPartOf: new Set(['_:c-3'])
              }));
            } catch (error) {
              upsertError = error;
            }

            transaction.upsert('_:c-3', () => ({ '@id': '_:c-3', '@type': new Set(['Conversation']) }));
          })
        );

        return { editError, upsertError };
      })

      .then('upsert() should throw immediately', (_, { upsertError }) =>
        expect(upsertError).toHaveProperty(
          'message',
          'Node "_:c-3" referenced by "isPartOf" of node "_:m-3" does not exist'
        )
      )
      .and('the next upsert() should throw', (_, { editError }) =>
        expect(editError).toHaveProperty(
          'message',
          'upsert() and delete() cannot be called after a failed upsert() or delete()'
        )
      )
      .and('the error should have the failed upsert() error as cause', (_, { editError, upsertError }) =>
        expect(editError).toHaveProperty('cause', upsertError)
      )
      .and('should not insert the child', ({ graph }) => expect(graph.queryByIdentifier('_:m-3')).toBeUndefined())
      .and('should not insert the parent', ({ graph }) => expect(graph.queryByIdentifier('_:c-3')).toBeUndefined());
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

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not insert the child', ({ graph }) => expect(graph.queryByIdentifier('_:m-3')).toBeUndefined());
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
        expect(graph.queryByIdentifier('_:c-2')).toHaveProperty('hasPart.size', 0);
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
        expect(graph.queryByIdentifier('_:m-2')).toHaveProperty('isPartOf.size', 0);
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
  'committing after a failed upsert()',
  bdd => {
    bdd
      .given('a graph with a conversation', createGraphWithConversation)

      .when('a failed upsert() is caught inside the transaction', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction => {
            try {
              transaction.upsert('_:c-1', node => {
                node!.hasPart!.delete('_:m-1');

                throw new Error('Artificial error');
              });
            } catch {}
          })
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should roll back', ({ graph }) => expect(partsOf(graph, '_:c-1', 'hasPart')).toEqual(['_:m-1', '_:m-2']));
  },
  facility
);

scenario(
  'calling delete() after a failed upsert()',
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

      .then('delete() should throw', (_, error) =>
        expect(error).toHaveProperty(
          'message',
          'upsert() and delete() cannot be called after a failed upsert() or delete()'
        )
      )
      .and('should not delete', ({ graph }) => expect(graph.queryByIdentifier('_:m-1')).toBeDefined());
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

            // Should not be able to continue the transaction.
            captureError(() => transaction.delete('_:m-2'));
          })
        )
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty('message', 'Transaction cannot be committed after a failed upsert() or delete()')
      )
      .and('should have the reentrancy error as cause', (_, error) =>
        expect(error).toHaveProperty('cause.message', 'upsert() and delete() cannot be called inside an updater')
      )
      .and('should roll back the upsert', ({ graph }) =>
        expect(graph.queryByIdentifier('_:c-1')).not.toHaveProperty('name')
      )
      .and('should not delete', ({ graph }) => {
        expect(graph.queryByIdentifier('_:m-1')).toBeDefined();
        expect(graph.queryByIdentifier('_:m-2')).toBeDefined();
      });
  },
  facility
);
