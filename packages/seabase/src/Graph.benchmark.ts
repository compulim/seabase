import { Graph, type GraphController } from './Graph.ts';
import { type NodeIdentifier } from './schema/NodeIdentifier.ts';
import { type NodeReference } from './schema/NodeReference.ts';

// Run with "npm run benchmark", environment variables:
// - BENCHMARK_DURATION_MS: duration of each measurement, defaults to 300.
// - BENCHMARK_SIZES: comma-separated number of children of the parent node, defaults to "10,100,1000,10000,100000".

type Scenario = {
  readonly name: string;
  run(controller: GraphController, size: number): () => unknown;
};

const DURATION_MS = +(process.env['BENCHMARK_DURATION_MS'] || 300);
const SIZES = (process.env['BENCHMARK_SIZES'] || '10,100,1000,10000,100000').split(',').map(size => +size);

let _sink: unknown;

/** Returns microseconds per operation. */
function measureTime(op: () => unknown): number {
  let batch = 1;
  let elapsed = 0;
  let count = 0;

  // Warm up and find a batch size which takes about 1 ms.
  for (const start = performance.now(); performance.now() - start < DURATION_MS / 3;) {
    const batchStart = performance.now();

    for (let index = 0; index < batch; index++) {
      _sink = op();
    }

    performance.now() - batchStart < 1 && (batch *= 2);
  }

  while (elapsed < DURATION_MS) {
    const start = performance.now();

    for (let index = 0; index < batch; index++) {
      _sink = op();
    }

    elapsed += performance.now() - start;
    count += batch;
  }

  return (elapsed * 1000) / count;
}

function childId(index: number): NodeIdentifier {
  return `_:m-${index}`;
}

/** Creates a graph with a parent node "_:c-1" with `size` children, and an unrelated node "_:c-2". */
function createGraph(size: number): GraphController {
  let controller: GraphController | undefined;

  new Graph({
    start(c) {
      controller = c;
    }
  });

  if (!controller) {
    throw new Error('start() must be called when graph is constructed');
  }

  controller.edit(transaction => {
    transaction.upsert('_:c-1', () => ({ '@id': '_:c-1', '@type': new Set(['Conversation']) }));
    transaction.upsert('_:c-2', () => ({ '@id': '_:c-2', '@type': new Set(['Conversation']) }));

    for (let index = 0; index < size; index++) {
      transaction.upsert(childId(index), () => ({
        '@id': childId(index),
        '@type': new Set(['Message']),
        isPartOf: new Set([{ '@id': '_:c-1' }])
      }));
    }
  });

  return controller;
}

const scenarios: readonly Scenario[] = [
  {
    // Baseline: no relationship involved.
    name: 'Insert and delete an unrelated node',
    run: controller => () => {
      controller.edit(transaction =>
        transaction.upsert('_:new', () => ({ '@id': '_:new', '@type': new Set(['Message']) }))
      );
      controller.edit(transaction => transaction.delete('_:new'));
    }
  },
  {
    name: 'Insert and delete a child of the parent with N children',
    run: controller => () => {
      controller.edit(transaction =>
        transaction.upsert('_:new', () => ({
          '@id': '_:new',
          '@type': new Set(['Message']),
          isPartOf: new Set([{ '@id': '_:c-1' }])
        }))
      );
      controller.edit(transaction => transaction.delete('_:new'));
    }
  },
  {
    name: 'Update a child in-place without changing relationship',
    run: controller => {
      let value = 0;

      return () =>
        controller.edit(transaction =>
          transaction.upsert(childId(0), node => {
            node!['value'] = value++;

            return node!;
          })
        );
    }
  },
  {
    name: 'Move a child to another parent and back (spread cloned)',
    run: controller => () => {
      controller.edit(transaction =>
        transaction.upsert(childId(0), node => ({ ...node!, isPartOf: new Set([{ '@id': '_:c-2' }]) }))
      );
      controller.edit(transaction =>
        transaction.upsert(childId(0), node => ({ ...node!, isPartOf: new Set([{ '@id': '_:c-1' }]) }))
      );
    }
  },
  {
    // Upserting a node snapshots its own "hasPart", this is O(N) of its children, but not O(size of graph).
    name: 'Update the parent with N children in-place',
    run: controller => {
      let value = 0;

      return () =>
        controller.edit(transaction =>
          transaction.upsert('_:c-1', node => {
            node!['value'] = value++;

            return node!;
          })
        );
    }
  },
  {
    // Owned "hasPart" is validated and diffed incrementally, only the changed child is visited.
    name: 'Add and delete a child of the parent with N children in-place',
    run: controller => {
      // Blank nodes in relationship sets are interned, so the reference can be kept to delete in O(1) without scanning.
      let blankNode: NodeReference | undefined;

      return () => {
        controller.edit(transaction =>
          transaction.upsert('_:c-1', node => {
            node!.hasPart!.add({ '@id': '_:c-2' });

            return node!;
          })
        );

        controller.edit(transaction =>
          transaction.upsert('_:c-1', node => {
            blankNode ??= node!.hasPart!.values().find(part => part['@id'] === '_:c-2');
            node!.hasPart!.delete(blankNode!);

            return node!;
          })
        );
      };
    }
  },
  {
    // Replaced "hasPart" must be fully validated and diffed.
    name: 'Update the parent with N children (spread cloned)',
    run: controller => () =>
      controller.edit(transaction =>
        transaction.upsert('_:c-1', node => ({ ...node!, hasPart: new Set(node!.hasPart) }))
      )
  },
  {
    // Link check at commit is proportional to the changes, failing a link should not scan the graph.
    name: 'Link to a non-existent parent and roll back',
    run: controller => () => {
      try {
        controller.edit(transaction =>
          transaction.upsert(childId(0), node => ({ ...node!, isPartOf: new Set([{ '@id': '_:c-404' }]) }))
        );
      } catch {}
    }
  }
];

function formatTime(microseconds: number): string {
  return microseconds < 1000 ? `${microseconds.toFixed(2)} µs` : `${(microseconds / 1000).toFixed(2)} ms`;
}

console.log(`# Graph relationship benchmark (time per operation, graph has N + 2 nodes)\n`);
console.log(`| Scenario | ${SIZES.map(size => `N = ${size}`).join(' | ')} |`);
console.log(`| - | ${SIZES.map(() => '-:').join(' | ')} |`);

for (const scenario of scenarios) {
  const cells = SIZES.map(size => formatTime(measureTime(scenario.run(createGraph(size), size))));

  console.log(`| ${scenario.name} | ${cells.join(' | ')} |`);
}
