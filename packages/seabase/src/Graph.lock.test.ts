import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Graph, type GraphController } from './Graph.ts';
import { type Node } from './Node.ts';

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

  controller.edit(transaction => {
    transaction.upsert('_:a', () => ({ '@id': '_:a', '@type': new Set(['Thing']), name: ['A'] }));
    transaction.upsert('_:b', () => ({ '@id': '_:b', '@type': new Set(['Thing']), name: ['B'] }));
  });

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

/** Tries to modify every kind of property of the node, returns errors thrown. */
function tryModify(node: Node): unknown[] {
  return [
    captureError(() => node['@type'].add('Person')),
    captureError(() => (node['@type'] = new Set(['Person']))),
    captureError(() => (node.identifier = new Set(['urn:x']))),
    captureError(() => (node.hasPart = new Set(['_:b']))),
    captureError(() => (node.temporal = new Date())),
    captureError(() => (node['name'] = ['X'])),
    captureError(() => (node['name'] as string[]).push('X')),
    captureError(() => delete node['name'])
  ];
}

scenario(
  'nodes are locked by default',
  bdd => {
    bdd
      .given('a graph with 2 nodes', createGraph)

      .when('a node is modified outside of edit()', ({ graph }) => tryModify(graph.queryByIdentifier('_:a')!))

      .then('should throw on every modification', (_, errors) => {
        expect(errors).toHaveLength(8);
        errors.forEach(error => expect(error).toBeInstanceOf(Error));
      })
      .and('should not modify', ({ graph }) => {
        const node = graph.queryByIdentifier('_:a')!;

        expect(Object.keys(node)).toEqual(['@id', '@type', 'name']);
        expect(Array.from(node['@type'])).toEqual(['Thing']);
        expect(node['name']).toEqual(['A']);
      })

      .when('a node is modified inside edit() but outside of its updater', ({ controller, graph }) => {
        let errors: unknown[] = [];

        controller.edit(() => {
          errors = tryModify(graph.queryByIdentifier('_:a')!);
        });

        return errors;
      })

      .then('should throw on every modification', (_, errors) =>
        errors.forEach(error => expect(error).toBeInstanceOf(Error))
      )
      .and('should not modify', ({ graph }) => expect(graph.queryByIdentifier('_:a')!['name']).toEqual(['A']));
  },
  facility
);

scenario(
  'only the node being upserted is unlocked',
  bdd => {
    bdd
      .given('a graph with 2 nodes', createGraph)

      .when('another node is modified inside the updater', ({ controller, graph }) => {
        let errors: unknown[] = [];

        controller.edit(transaction =>
          transaction.upsert('_:a', node => {
            errors = tryModify(graph.queryByIdentifier('_:b')!);

            return node!;
          })
        );

        return errors;
      })

      .then('should throw on every modification', (_, errors) =>
        errors.forEach(error => expect(error).toBeInstanceOf(Error))
      )
      .and('should not modify the other node', ({ graph }) =>
        expect(graph.queryByIdentifier('_:b')!['name']).toEqual(['B'])
      )

      .when('the node is modified inside its own updater', ({ controller }) =>
        controller.edit(transaction =>
          transaction.upsert('_:a', node => {
            (node!['name'] as string[]).push('AA');

            return node!;
          })
        )
      )

      .then('should modify', ({ graph }) => expect(graph.queryByIdentifier('_:a')!['name']).toEqual(['A', 'AA']));
  },
  facility
);

scenario(
  'node is locked immediately after its updater',
  bdd => {
    bdd
      .given('a graph with 2 nodes', createGraph)

      .when('the node captured in the updater is modified after upsert() in the same transaction', ({ controller }) => {
        let errors: unknown[] = [];

        controller.edit(transaction => {
          let captured: Node | undefined;

          transaction.upsert('_:a', node => (captured = node!));

          errors = tryModify(captured!);
        });

        return errors;
      })

      .then('should throw on every modification', (_, errors) =>
        errors.forEach(error => expect(error).toBeInstanceOf(Error))
      )
      .and('should not modify', ({ graph }) => expect(graph.queryByIdentifier('_:a')!['name']).toEqual(['A']))

      .when('the updater throws', ({ controller, graph }) => {
        const error = captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:a', () => {
              throw new Error('Artificial');
            })
          )
        );

        return { error, node: graph.queryByIdentifier('_:a')! };
      })

      .then('should throw', (_, { error }) => expect(error).toBeInstanceOf(Error))
      .and('should keep the node locked', (_, { node }) =>
        tryModify(node).forEach(error => expect(error).toBeInstanceOf(Error))
      )

      .when('a node is inserted', ({ controller, graph }) => {
        controller.edit(transaction =>
          transaction.upsert('_:c', () => ({ '@id': '_:c', '@type': new Set(['Thing']) }))
        );

        return graph.queryByIdentifier('_:c')!;
      })

      .then('should be locked', (_, node) => tryModify(node).forEach(error => expect(error).toBeInstanceOf(Error)));
  },
  facility
);

scenario(
  'updater catching an error thrown by a setter',
  bdd => {
    bdd
      .given('a graph with 2 nodes', createGraph)

      .when('the updater catches an error thrown by a setter and returns the node', ({ controller }) =>
        captureError(() =>
          controller.edit(transaction =>
            transaction.upsert('_:a', node => {
              try {
                node!['name'] = ['AA', {}];
              } catch {
                // Intentionally ignored, setters are atomic, the node is not modified.
              }

              return node!;
            })
          )
        )
      )

      .then('should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should not modify the node', ({ graph }) => expect(graph.queryByIdentifier('_:a')!['name']).toEqual(['A']));
  },
  facility
);
