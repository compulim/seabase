import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Graph, type GraphController } from './Graph.ts';
import { type Node } from './schema/Node.ts';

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

function createGraphWithParents(): { readonly controller: GraphController; readonly graph: Graph } {
  const precondition = createGraph();

  precondition.controller.edit(transaction => {
    transaction.upsert('_:c-00001', () => ({
      '@id': '_:c-00001',
      '@type': new Set(['Conversation']),
      identifier: new Set(['urn:com-example:c-00001'])
    }));

    transaction.upsert('_:c-00002', () => ({ '@id': '_:c-00002', '@type': new Set(['Conversation']) }));
  });

  return precondition;
}

function createGraphWithChild(): { readonly controller: GraphController; readonly graph: Graph } {
  const precondition = createGraphWithParents();

  precondition.controller.edit(transaction =>
    transaction.upsert('_:m-00001', () => ({
      '@id': '_:m-00001',
      '@type': new Set(['Message']),
      isPartOf: new Set([{ '@id': '_:c-00001' }, { '@id': '_:c-00002' }])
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

function partIds(node: Node | undefined, key: 'hasPart' | 'isPartOf'): string[] | undefined {
  const parts = node?.[key];

  return parts && Array.from(parts, part => part['@id']);
}

function isUndoable(value: unknown): boolean {
  return typeof value === 'object' && !!value && Symbol.for('undoability.checkpoint') in value;
}

scenario(
  'Graph.upsert() a child with "isPartOf" an existing parent',
  bdd => {
    bdd
      .given('a graph with parents', createGraphWithParents)

      .when('a child is upserted with "isPartOf" pointing to the parent', ({ controller, graph }) => {
        let dirtyHasPart: string[] | undefined;

        const affected = controller.edit(transaction => {
          transaction.upsert('_:m-00001', () => ({
            '@id': '_:m-00001',
            '@type': new Set(['Message']),
            isPartOf: new Set([{ '@id': '_:c-00001' }])
          }));

          // Dirty read immediately after upsert().
          dirtyHasPart = partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart');
        });

        return { affected, dirtyHasPart };
      })

      .then('should link the parent immediately after upsert()', (_, { dirtyHasPart }) =>
        expect(dirtyHasPart).toEqual(['_:m-00001'])
      )
      .and('should link the parent after commit', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00001'])
      )
      .and('should store the blank node as a strict node reference', ({ graph }) =>
        expect(Array.from(graph.queryByIdentifier('_:c-00001')?.hasPart ?? [])).toEqual([{ '@id': '_:m-00001' }])
      )
      .and('should use undoable sets', ({ graph }) => {
        expect(isUndoable(graph.queryByIdentifier('_:c-00001')?.hasPart)).toBe(true);
        expect(isUndoable(graph.queryByIdentifier('_:m-00001')?.isPartOf)).toBe(true);
      })
      .and('should report both child and parent (with its identifier) as affected', (_, { affected }) =>
        expect(Array.from(affected).sort()).toEqual(['_:c-00001', '_:m-00001', 'urn:com-example:c-00001'])
      )
      .and('should not touch the other parent', ({ graph }) =>
        expect(graph.queryByIdentifier('_:c-00002')).not.toHaveProperty('hasPart')
      );
  },
  facility
);

scenario(
  'Graph.upsert() a parent with "hasPart" an existing child',
  bdd => {
    bdd
      .given('a graph with parents', createGraphWithParents)
      .and('a child', precondition => {
        precondition.controller.edit(transaction =>
          transaction.upsert('_:m-00001', () => ({ '@id': '_:m-00001', '@type': new Set(['Message']) }))
        );

        return precondition;
      })

      .when('the parent is updated in-place to have the child', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:c-00002', node => {
            node!.hasPart = new Set([{ '@id': '_:m-00001' }]);

            return node!;
          })
        )
      )

      .then('should link the child', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:m-00001'), 'isPartOf')).toEqual(['_:c-00002'])
      )
      .and('should report both parent and child as affected', (_, affected) =>
        expect(Array.from(affected).sort()).toEqual(['_:c-00002', '_:m-00001'])
      );
  },
  facility
);

scenario(
  'Graph.upsert() a child with multiple parents',
  bdd => {
    bdd
      .given('a graph with a child of 2 parents', createGraphWithChild)

      .when('the child is read', () => {})

      .then('should link both parents', ({ graph }) => {
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00001']);
        expect(partIds(graph.queryByIdentifier('_:c-00002'), 'hasPart')).toEqual(['_:m-00001']);
      })

      .when('the child removes one parent via in-place modification of the set', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:m-00001', node => {
            for (const part of node!.isPartOf!) {
              part['@id'] === '_:c-00002' && node!.isPartOf!.delete(part);
            }

            return node!;
          })
        )
      )

      .then('should unlink the old parent and remove the empty "hasPart"', ({ graph }) =>
        expect(graph.queryByIdentifier('_:c-00002')).not.toHaveProperty('hasPart')
      )
      .and('should keep the other parent', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00001'])
      )
      .and('should report the unlinked parent as affected', (_, affected) =>
        expect(Array.from(affected).sort()).toEqual(['_:c-00002', '_:m-00001'])
      )

      .when('the child is spread cloned without "isPartOf"', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:m-00001', node => {
            const { isPartOf: _, ...rest } = node!;

            return rest;
          })
        )
      )

      .then('should unlink all parents', ({ graph }) => {
        expect(graph.queryByIdentifier('_:c-00001')).not.toHaveProperty('hasPart');
        expect(graph.queryByIdentifier('_:c-00002')).not.toHaveProperty('hasPart');
      });
  },
  facility
);

scenario(
  'Graph.upsert() a child adding a parent via in-place modification of the set',
  bdd => {
    bdd
      .given('a graph with parents', createGraphWithParents)
      .and('a child of the first parent', precondition => {
        precondition.controller.edit(transaction =>
          transaction.upsert('_:m-00001', () => ({
            '@id': '_:m-00001',
            '@type': new Set(['Message']),
            isPartOf: new Set([{ '@id': '_:c-00001' }])
          }))
        );

        return { ...precondition, isPartOf: precondition.graph.queryByIdentifier('_:m-00001')?.isPartOf };
      })

      .when('the child adds the second parent in-place', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:m-00001', node => {
            node!.isPartOf!.add({ '@id': '_:c-00002' });

            return node!;
          })
        )
      )

      .then('should link the second parent', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00002'), 'hasPart')).toEqual(['_:m-00001'])
      )
      .and('should keep the same set', ({ graph, isPartOf }) =>
        expect(graph.queryByIdentifier('_:m-00001')?.isPartOf).toBe(isPartOf)
      )
      .and('should have both parents', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:m-00001'), 'isPartOf')).toEqual(['_:c-00001', '_:c-00002'])
      );
  },
  facility
);

scenario(
  'Graph.upsert() a parent without its child',
  bdd => {
    bdd
      .given('a graph with a child of 2 parents', createGraphWithChild)

      .when('the parent is replaced without "hasPart"', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:c-00001', () => ({ '@id': '_:c-00001', '@type': new Set(['Conversation']) }))
        )
      )

      .then('should unlink the parent from the child', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:m-00001'), 'isPartOf')).toEqual(['_:c-00002'])
      );
  },
  facility
);

scenario(
  'Graph.upsert() a child before its parent in the same transaction',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)

      .when('a child is upserted before its parent is upserted', ({ controller }) =>
        controller.edit(transaction => {
          transaction.upsert('_:m-00001', () => ({
            '@id': '_:m-00001',
            '@type': new Set(['Message']),
            isPartOf: new Set([{ '@id': '_:c-00001' }])
          }));

          transaction.upsert('_:c-00001', () => ({ '@id': '_:c-00001', '@type': new Set(['Conversation']) }));
        })
      )

      .then('should link the parent when it is inserted', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00001'])
      );
  },
  facility
);

scenario(
  'Graph.edit() with a link to a node which does not exist',
  bdd => {
    bdd
      .given('a graph with a child of 2 parents', createGraphWithChild)

      .when('the child is linked to a non-existent parent', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:m-00001', node => ({
              ...node!,
              isPartOf: new Set([{ '@id': '_:c-00001' }, { '@id': '_:c-99999' }]),
              text: 'Hello'
            }))
          )
        )
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty(
          'message',
          'Node "_:c-99999" referenced in "isPartOf" of node "_:m-00001" does not exist'
        )
      )
      .and('should restore the child', ({ graph }) => {
        expect(graph.queryByIdentifier('_:m-00001')).not.toHaveProperty('text');
        expect(partIds(graph.queryByIdentifier('_:m-00001'), 'isPartOf')).toEqual(['_:c-00001', '_:c-00002']);
      })
      .and('should restore the unlinked parent', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00002'), 'hasPart')).toEqual(['_:m-00001'])
      )

      .when('the child is linked to a parent by its "identifier" instead of "@id"', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:m-00001', node => ({
              ...node!,
              isPartOf: new Set([{ '@id': 'urn:com-example:c-00001' }])
            }))
          )
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should restore the parent', ({ graph }) => {
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00001']);
        expect(partIds(graph.queryByIdentifier('_:c-00002'), 'hasPart')).toEqual(['_:m-00001']);
      });
  },
  facility
);

scenario(
  'Graph.edit() with a link to a node which does not exist and is unlinked later',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)

      .when('a child is linked to a non-existent parent and unlinked in the same transaction', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction => {
            transaction.upsert('_:m-00001', () => ({
              '@id': '_:m-00001',
              '@type': new Set(['Message']),
              isPartOf: new Set([{ '@id': '_:c-99999' }])
            }));

            transaction.upsert('_:m-00001', () => ({ '@id': '_:m-00001', '@type': new Set(['Message']) }));
          })
        )
      )

      .then('should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should insert the child', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-00001')).toHaveProperty('@id', '_:m-00001')
      );
  },
  facility
);

scenario(
  'Graph.edit() should restore auto-inversed links on failure',
  bdd => {
    bdd
      .given('a graph with parents', createGraphWithParents)

      .when('a child is linked and then the transaction fails', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction => {
            transaction.upsert('_:m-00001', () => ({
              '@id': '_:m-00001',
              '@type': new Set(['Message']),
              isPartOf: new Set([{ '@id': '_:c-00001' }])
            }));

            throw new Error('Artificial error');
          })
        )
      )

      .then('should throw', (_, error) => expect(error).toHaveProperty('message', 'Artificial error'))
      .and('should restore the parent', ({ graph }) =>
        expect(graph.queryByIdentifier('_:c-00001')).not.toHaveProperty('hasPart')
      )
      .and('should not insert the child', ({ graph }) => expect(graph.queryByIdentifier('_:m-00001')).toBeUndefined());
  },
  facility
);

scenario(
  'Graph.delete() a child',
  bdd => {
    bdd
      .given('a graph with a child of 2 parents', createGraphWithChild)

      .when('the child is deleted', ({ controller }) => controller.edit(transaction => transaction.delete('_:m-00001')))

      .then('should unlink all parents', ({ graph }) => {
        expect(graph.queryByIdentifier('_:c-00001')).not.toHaveProperty('hasPart');
        expect(graph.queryByIdentifier('_:c-00002')).not.toHaveProperty('hasPart');
      })
      .and('should report parents as affected', (_, affected) =>
        expect(Array.from(affected).sort()).toEqual(['_:c-00001', '_:c-00002', '_:m-00001', 'urn:com-example:c-00001'])
      );
  },
  facility
);

scenario(
  'Graph.upsert() with cyclic relationship',
  bdd => {
    bdd
      .given('a graph and a controller', createGraph)

      .when('2 nodes are parent of each other', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction => {
            transaction.upsert('_:a', () => ({
              '@id': '_:a',
              '@type': new Set(['Thing']),
              hasPart: new Set([{ '@id': '_:b' }])
            }));

            transaction.upsert('_:b', () => ({
              '@id': '_:b',
              '@type': new Set(['Thing']),
              hasPart: new Set([{ '@id': '_:a' }])
            }));
          })
        )
      )

      .then('should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should link both ways', ({ graph }) => {
        expect(partIds(graph.queryByIdentifier('_:a'), 'hasPart')).toEqual(['_:b']);
        expect(partIds(graph.queryByIdentifier('_:a'), 'isPartOf')).toEqual(['_:b']);
        expect(partIds(graph.queryByIdentifier('_:b'), 'hasPart')).toEqual(['_:a']);
        expect(partIds(graph.queryByIdentifier('_:b'), 'isPartOf')).toEqual(['_:a']);
      });
  },
  facility
);

scenario(
  'Graph.edit() with a failed upsert() caught by the transactor',
  bdd => {
    bdd
      .given('a graph with a child of 2 parents', createGraphWithChild)

      .when('the parent is modified in-place to an invalid node and the error is caught', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction => {
            try {
              transaction.upsert('_:c-00001', node => {
                node!.hasPart!.clear();

                return node!;
              });
            } catch {}
          })
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should restore the parent', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00001'])
      )
      .and('should keep the child', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:m-00001'), 'isPartOf')).toEqual(['_:c-00001', '_:c-00002'])
      );
  },
  facility
);

scenario(
  'Graph.upsert() modifying the owned "hasPart" in-place',
  bdd => {
    bdd
      .given('a graph with a child of 2 parents and a second child', () => {
        const precondition = createGraphWithChild();

        precondition.controller.edit(transaction =>
          transaction.upsert('_:m-00002', () => ({ '@id': '_:m-00002', '@type': new Set(['Message']) }))
        );

        return precondition;
      })

      .when('the parent adds a non-interned blank node and deletes an existing child in-place', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:c-00001', node => {
            const [existing] = node!.hasPart!;

            node!.hasPart!.add({ '@id': '_:m-00002' });
            node!.hasPart!.delete(existing!);

            return node!;
          })
        )
      )

      .then('should link the parent to the new child only', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00002'])
      )
      .and('should link the new child to the parent', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:m-00002'), 'isPartOf')).toEqual(['_:c-00001'])
      )
      .and('should unlink the old child from the parent', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:m-00001'), 'isPartOf')).toEqual(['_:c-00002'])
      )
      .and('should keep the owned set', ({ graph }) =>
        expect(isUndoable(graph.queryByIdentifier('_:c-00001')?.hasPart)).toBe(true)
      )

      .when('the parent re-adds a blank node of an existing child in-place', ({ controller, graph }) => {
        const hasPart = graph.queryByIdentifier('_:c-00001')?.hasPart;

        controller.edit(transaction =>
          transaction.upsert('_:c-00001', node => {
            node!.hasPart!.add({ '@id': '_:m-00002' });

            return node!;
          })
        );

        return hasPart;
      })

      .then('should not duplicate the child', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00002'])
      )
      .and('should keep the same set', ({ graph }, hasPart) =>
        expect(graph.queryByIdentifier('_:c-00001')?.hasPart).toBe(hasPart)
      );
  },
  facility
);

scenario(
  'Graph.upsert() adding an invalid value to the owned "hasPart" in-place',
  bdd => {
    bdd
      .given('a graph with a child of 2 parents', createGraphWithChild)

      .when('add() is called with a value which is not a blank node', ({ controller }) => {
        let addError: unknown;

        const editError = captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:c-00001', node => {
              node!.hasPart!.add({ '@id': '_:m-00002' });

              addError = captureError(() =>
                node!.hasPart!.add({ '@id': '_:m-00003', name: 'Invalid' } as unknown as { '@id': '_:m-00003' })
              );

              return node!;
            })
          )
        );

        return { addError, editError };
      })

      .then('add() should throw immediately', (_, { addError }) => expect(addError).toBeInstanceOf(Error))
      .and('add(undefined) should throw', ({ graph }) =>
        expect(() => graph.queryByIdentifier('_:m-00001')!.isPartOf!.add(undefined as never)).toThrow()
      )
      .and('edit() should throw', (_, { editError }) => expect(editError).toBeInstanceOf(Error))
      .and('should restore the parent', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00001'])
      );
  },
  facility
);

scenario(
  'Graph.upsert() adding itself to the owned "hasPart" in-place',
  bdd => {
    bdd
      .given('a graph with a child of 2 parents', createGraphWithChild)

      .when('the parent adds its alias in-place', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:c-00001', node => {
              node!.hasPart!.add({ '@id': 'urn:com-example:c-00001' });

              return node!;
            })
          )
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should restore the parent', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00001'])
      )

      .when('the parent adds a child as its new alias', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:c-00001', node => ({ ...node!, identifier: new Set(['_:m-00001' as const]) }))
          )
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should restore the parent', ({ graph }) =>
        expect(Array.from(graph.queryByIdentifier('_:c-00001')?.identifier ?? [])).toEqual(['urn:com-example:c-00001'])
      );
  },
  facility
);

scenario(
  'Graph.upsert() replacing "hasPart" with a spread clone',
  bdd => {
    bdd
      .given('a graph with a child of 2 parents', createGraphWithChild)

      .when('the parent spread clones "hasPart" with an invalid value', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:c-00001', node => ({
              ...node!,
              hasPart: new Set([...node!.hasPart!, { '@id': '_:m-00002', name: 'Invalid' } as never])
            }))
          )
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should restore the parent', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00001'])
      )

      .when('the owned set is modified in-place, then replaced by a spread clone', ({ controller }) =>
        controller.edit(transaction => {
          transaction.upsert('_:m-00002', () => ({ '@id': '_:m-00002', '@type': new Set(['Message']) }));
          transaction.upsert('_:m-00003', () => ({ '@id': '_:m-00003', '@type': new Set(['Message']) }));
          transaction.upsert('_:c-00001', node => {
            node!.hasPart!.add({ '@id': '_:m-00002' });

            return { ...node!, hasPart: new Set([{ '@id': '_:m-00003' }]) };
          });
        })
      )

      .then('should link to children in the spread clone only', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00003'])
      )
      .and('should unlink the old child', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:m-00001'), 'isPartOf')).toEqual(['_:c-00002'])
      )
      .and('should not link the child only added to the discarded set', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-00002')?.isPartOf).toBeUndefined()
      )
      .and('should link the new child', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:m-00003'), 'isPartOf')).toEqual(['_:c-00001'])
      )
      .and('should replace with an owned set', ({ graph }) =>
        expect(isUndoable(graph.queryByIdentifier('_:c-00001')?.hasPart)).toBe(true)
      );
  },
  facility
);

scenario(
  'Graph.upsert() inside an updater',
  bdd => {
    bdd
      .given('a graph with a child', createGraphWithChild)

      .when('the updater of the parent calls upsert() on itself', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:c-00001', node => {
              node!.hasPart!.delete({ '@id': '_:m-00001' });

              transaction.upsert('_:c-00001', node => node!);

              return node!;
            })
          )
        )
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty('message', 'upsert() and delete() must not be called inside an updater')
      )
      .and('should restore the parent', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00001'])
      )
      .and('should restore the child', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:m-00001'), 'isPartOf')).toEqual(['_:c-00001', '_:c-00002'])
      );
  },
  facility
);

scenario(
  'Graph.upsert() inside an updater of another node',
  bdd => {
    bdd
      .given('a graph with parents', createGraphWithParents)

      .when('the updater of a parent calls upsert() on a child and the error is caught', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:c-00001', node => {
              captureError(() =>
                transaction.upsert('_:m-00001', () => ({
                  '@id': '_:m-00001',
                  '@type': new Set(['Message']),
                  isPartOf: new Set([{ '@id': '_:c-00001' }])
                }))
              );

              return node!;
            })
          )
        )
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty('message', 'upsert() and delete() must not be called inside an updater')
      )
      .and('should not insert the child', ({ graph }) => expect(graph.queryByIdentifier('_:m-00001')).toBeUndefined())
      .and('should not link the parent', ({ graph }) =>
        expect(graph.queryByIdentifier('_:c-00001')?.hasPart).toBeUndefined()
      );
  },
  facility
);

scenario(
  'Graph.delete() inside an updater',
  bdd => {
    bdd
      .given('a graph with a child', createGraphWithChild)

      .when('the updater of the parent calls delete() on the child', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:c-00001', node => {
              transaction.delete('_:m-00001');

              return node!;
            })
          )
        )
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty('message', 'upsert() and delete() must not be called inside an updater')
      )
      .and('should keep the child', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:m-00001'), 'isPartOf')).toEqual(['_:c-00001', '_:c-00002'])
      )
      .and('should keep the parent', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00001'])
      );
  },
  facility
);

scenario(
  'Graph.upsert() swapping "hasPart" and "isPartOf" of a node',
  bdd => {
    bdd
      .given('a graph with a child', createGraphWithChild)
      .and('the child has a child', precondition => {
        precondition.controller.edit(transaction =>
          transaction.upsert('_:m-00002', () => ({
            '@id': '_:m-00002',
            '@type': new Set(['Message']),
            isPartOf: new Set([{ '@id': '_:m-00001' }])
          }))
        );

        return precondition;
      })

      .when('the relationship sets are swapped', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:m-00001', node => ({ ...node!, hasPart: node!.isPartOf, isPartOf: node!.hasPart }))
        )
      )

      .then('should have the old parents as children', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:m-00001'), 'hasPart')).toEqual(['_:c-00001', '_:c-00002'])
      )
      .and('should have the old child as parent', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:m-00001'), 'isPartOf')).toEqual(['_:m-00002'])
      )
      .and('should inverse the old parents', ({ graph }) => {
        expect(graph.queryByIdentifier('_:c-00001')?.hasPart).toBeUndefined();
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'isPartOf')).toEqual(['_:m-00001']);
        expect(partIds(graph.queryByIdentifier('_:c-00002'), 'isPartOf')).toEqual(['_:m-00001']);
      })
      .and('should inverse the old child', ({ graph }) => {
        expect(graph.queryByIdentifier('_:m-00002')?.isPartOf).toBeUndefined();
        expect(partIds(graph.queryByIdentifier('_:m-00002'), 'hasPart')).toEqual(['_:m-00001']);
      });
  },
  facility
);

scenario(
  'Graph.upsert() moving "isPartOf" to "hasPart" of a node',
  bdd => {
    bdd
      .given('a graph with a child', createGraphWithChild)

      .when('the parents become children', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:m-00001', node => ({ ...node!, hasPart: node!.isPartOf, isPartOf: undefined }))
        )
      )

      .then('should have the old parents as children', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:m-00001'), 'hasPart')).toEqual(['_:c-00001', '_:c-00002'])
      )
      .and('should have no parents', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-00001')?.isPartOf).toBeUndefined()
      )
      .and('should inverse the old parents', ({ graph }) => {
        expect(graph.queryByIdentifier('_:c-00001')?.hasPart).toBeUndefined();
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'isPartOf')).toEqual(['_:m-00001']);
      });
  },
  facility
);

scenario(
  'Graph.edit() should restore a relationship set modified and then detached on failure',
  bdd => {
    bdd
      .given('a graph with a child of 2 parents', createGraphWithChild)

      .when('the parents are removed one by one and then the transaction fails', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction => {
            transaction.upsert('_:m-00001', node => {
              node!.isPartOf!.delete({ '@id': '_:c-00001' });

              return node!;
            });

            transaction.upsert('_:m-00001', node => ({ ...node!, isPartOf: undefined }));

            throw new Error('Artificial error');
          })
        )
      )

      .then('should throw', (_, error) => expect(error).toHaveProperty('message', 'Artificial error'))
      .and('should restore the parents of the child', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:m-00001'), 'isPartOf')).toEqual(['_:c-00001', '_:c-00002'])
      )
      .and('should restore the parents', ({ graph }) => {
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00001']);
        expect(partIds(graph.queryByIdentifier('_:c-00002'), 'hasPart')).toEqual(['_:m-00001']);
      })
      .and('should be undoable after restore', ({ graph }) =>
        expect(isUndoable(graph.queryByIdentifier('_:m-00001')?.isPartOf)).toBe(true)
      );
  },
  facility
);

scenario(
  'Graph.upsert() with a relationship set detached, modified, and then re-attached',
  bdd => {
    bdd
      .given('a graph with a child of 2 parents and a new parent', () => {
        const precondition = createGraphWithChild();

        precondition.controller.edit(transaction =>
          transaction.upsert('_:c-00003', () => ({ '@id': '_:c-00003', '@type': new Set(['Conversation']) }))
        );

        return precondition;
      })

      .when('the set is detached, a parent is added to it, and then it is re-attached', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:m-00001', node => {
            const isPartOf = node!.isPartOf!;

            delete node!.isPartOf;
            isPartOf.add({ '@id': '_:c-00003' });
            node!.isPartOf = isPartOf;

            return node!;
          })
        )
      )

      .then('should have the new parent', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:m-00001'), 'isPartOf')).toEqual([
          '_:c-00001',
          '_:c-00002',
          '_:c-00003'
        ])
      )
      .and('should inverse the new parent', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00003'), 'hasPart')).toEqual(['_:m-00001'])
      )
      .and('should keep the old parents', ({ graph }) => {
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00001']);
        expect(partIds(graph.queryByIdentifier('_:c-00002'), 'hasPart')).toEqual(['_:m-00001']);
      });
  },
  facility
);

scenario(
  'Graph.upsert() with a relationship set detached, modified, and not re-attached',
  bdd => {
    bdd
      .given('a graph with a child of 2 parents and a new parent', () => {
        const precondition = createGraphWithChild();

        precondition.controller.edit(transaction =>
          transaction.upsert('_:c-00003', () => ({ '@id': '_:c-00003', '@type': new Set(['Conversation']) }))
        );

        return precondition;
      })

      .when('the set is detached and a parent is added to it', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:m-00001', node => {
            const isPartOf = node!.isPartOf!;

            delete node!.isPartOf;
            isPartOf.add({ '@id': '_:c-00003' });

            return node!;
          })
        )
      )

      .then('should have no parents', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-00001')?.isPartOf).toBeUndefined()
      )
      .and('should unlink all parents', ({ graph }) => {
        expect(graph.queryByIdentifier('_:c-00001')?.hasPart).toBeUndefined();
        expect(graph.queryByIdentifier('_:c-00002')?.hasPart).toBeUndefined();
        expect(graph.queryByIdentifier('_:c-00003')?.hasPart).toBeUndefined();
      });
  },
  facility
);

scenario(
  'Graph.upsert() should keep the same relationship set after all parts are removed and added back',
  bdd => {
    bdd
      .given('a graph with a child of 2 parents', createGraphWithChild)

      .when('the child is removed from its parents and added back', ({ controller, graph }) => {
        const before = graph.queryByIdentifier('_:c-00001')?.hasPart;

        controller.edit(transaction => transaction.upsert('_:m-00001', node => ({ ...node!, isPartOf: undefined })));

        const removed = graph.queryByIdentifier('_:c-00001')?.hasPart;

        controller.edit(transaction =>
          transaction.upsert('_:m-00001', node => ({ ...node!, isPartOf: new Set([{ '@id': '_:c-00001' }]) }))
        );

        return { before, removed, after: graph.queryByIdentifier('_:c-00001')?.hasPart };
      })

      .then('should remove the property when empty', (_, { removed }) => expect(removed).toBeUndefined())
      .and('should re-attach the same set', (_, { after, before }) => expect(after).toBe(before))
      .and('should have the child', (_, { after }) =>
        expect(after && Array.from(after, part => part['@id'])).toEqual(['_:m-00001'])
      );
  },
  facility
);

scenario(
  'Graph.edit() should restore a relationship set created lazily on failure',
  bdd => {
    bdd
      .given('a graph with parents', createGraphWithParents)

      .when('a child is linked and then the transaction fails', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction => {
            transaction.upsert('_:m-00001', () => ({
              '@id': '_:m-00001',
              '@type': new Set(['Message']),
              isPartOf: new Set([{ '@id': '_:c-00001' }])
            }));

            throw new Error('Artificial error');
          })
        )
      )

      .then('should throw', (_, error) => expect(error).toHaveProperty('message', 'Artificial error'))
      .and('should not have the child', ({ graph }) => expect(graph.queryByIdentifier('_:m-00001')).toBeUndefined())
      .and('should not have the property on the parent', ({ graph }) =>
        expect(graph.queryByIdentifier('_:c-00001')?.hasPart).toBeUndefined()
      )
      .and('should link again in a later transaction', ({ controller, graph }) => {
        controller.edit(transaction =>
          transaction.upsert('_:m-00001', () => ({
            '@id': '_:m-00001',
            '@type': new Set(['Message']),
            isPartOf: new Set([{ '@id': '_:c-00001' }])
          }))
        );

        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00001']);
      });
  },
  facility
);

scenario(
  'Graph.edit() inside an updater',
  bdd => {
    bdd
      .given('a graph with a child', createGraphWithChild)

      .when('the updater of the parent calls edit() and the outer transaction fails', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:c-00001', node => {
              node!.hasPart!.delete({ '@id': '_:m-00001' });

              const nestedError = captureError(() =>
                controller.edit(transaction =>
                  transaction.upsert('_:m-00002', () => ({
                    '@id': '_:m-00002',
                    '@type': new Set(['Message']),
                    isPartOf: new Set([{ '@id': '_:c-00001' }])
                  }))
                )
              );

              throw nestedError;
            })
          )
        )
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty('message', 'edit() must not be called inside another edit()')
      )
      .and('should not insert the other child', ({ graph }) =>
        expect(graph.queryByIdentifier('_:m-00002')).toBeUndefined()
      )
      .and('should restore the parent', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00001'])
      )
      .and('should be editable afterward', ({ controller, graph }) => {
        controller.edit(transaction => transaction.delete('_:m-00001'));

        expect(graph.queryByIdentifier('_:c-00001')?.hasPart).toBeUndefined();
      });
  },
  facility
);

scenario(
  'Graph.upsert() with an invalid replaced relationship set',
  bdd => {
    bdd
      .given('a graph with a child', createGraphWithChild)

      .when('the parent replaces "hasPart" with a set containing a non-reference', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:c-00001', node => ({
              ...node!,
              hasPart: new Set([{ '@id': '_:m-00001', name: 'John' } as { '@id': '_:m-00001' }])
            }))
          )
        )
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty('message', 'Node reference must be a blank node')
      )
      .and('should keep the child', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00001'])
      );
  },
  facility
);

scenario(
  'Graph.upsert() with an empty replaced relationship set',
  bdd => {
    bdd
      .given('a graph with a child', createGraphWithChild)

      .when('the parent replaces "hasPart" with an empty set', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction => transaction.upsert('_:c-00001', node => ({ ...node!, hasPart: new Set() })))
        )
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty('message', '"hasPart" property must not be empty, delete the property instead')
      )
      .and('should keep the child', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00001'])
      );
  },
  facility
);

scenario(
  'Graph.upsert() with a non-set relationship property',
  bdd => {
    bdd
      .given('a graph with a child', createGraphWithChild)

      .when('the parent replaces "hasPart" with an array', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert(
              '_:c-00001',
              node => ({ ...node!, hasPart: [{ '@id': '_:m-00001' }] }) as unknown as Node
            )
          )
        )
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should keep the child', ({ graph }) =>
        expect(partIds(graph.queryByIdentifier('_:c-00001'), 'hasPart')).toEqual(['_:m-00001'])
      );
  },
  facility
);
