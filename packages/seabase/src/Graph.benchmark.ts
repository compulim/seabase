/// <reference types="node" />

import { Graph, type GraphController } from './Graph.ts';
import { type NodeIdentifier } from './schema/NodeIdentifier.ts';

// Run with "npm run benchmark", environment variables:
// - BENCHMARK_DURATION_MS: duration of each measurement, defaults to 200.
// - BENCHMARK_SIZES: comma-separated number of children of the parent node, defaults to "10,100,1000,10000,100000".
//
// The graph has a parent node "_:c-1" with N children, and an unrelated parent node "_:c-2".
// Operations involving a single child should be O(1) regardless of N.

type Scenario = {
  readonly name: string;
  setup(controller: GraphController): () => unknown;
};

const DURATION_MS = +(process.env['BENCHMARK_DURATION_MS'] || 200);
const SIZES = (process.env['BENCHMARK_SIZES'] || '10,100,1000,10000,100000').split(',').map(size => +size);

let _sink: unknown;

function collectGarbage(): void {
  globalThis.gc?.();
  globalThis.gc?.();
}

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

/** Returns approximated bytes allocated (short-lived objects included) per operation, `undefined` if GC kicked in. */
function measureAllocation(op: () => unknown): number | undefined {
  const count = 200;

  collectGarbage();

  const before = process.memoryUsage().heapUsed;

  for (let index = 0; index < count; index++) {
    _sink = op();
  }

  const allocated = (process.memoryUsage().heapUsed - before) / count;

  return allocated >= 0 ? allocated : undefined;
}

/** Estimates the exponent "k" in O(n^k) using least squares regression on log-log scale. */
function estimateComplexity(values: readonly number[]): string {
  const xs = SIZES.map(size => Math.log(size));
  const ys = values.map(value => Math.log(Math.max(value, 0.01)));
  const meanX = xs.reduce((sum, x) => sum + x, 0) / xs.length;
  const meanY = ys.reduce((sum, y) => sum + y, 0) / ys.length;
  let numerator = 0;
  let denominator = 0;

  for (let index = 0; index < xs.length; index++) {
    numerator += ((xs[index] as number) - meanX) * ((ys[index] as number) - meanY);
    denominator += ((xs[index] as number) - meanX) ** 2;
  }

  const slope = denominator ? numerator / denominator : 0;

  return `${slope < 0.15 ? 'O(1)' : slope < 0.6 ? 'O(log n)' : slope < 1.3 ? 'O(n)' : 'O(n^k)'} (n^${slope.toFixed(2)})`;
}

function formatBytes(bytes: number | undefined): string {
  return typeof bytes === 'undefined'
    ? 'n/a'
    : bytes >= 1024 * 1024
      ? `${(bytes / 1024 / 1024).toFixed(2)} MB`
      : bytes >= 1024
        ? `${(bytes / 1024).toFixed(1)} KB`
        : `${Math.round(bytes)} B`;
}

function formatTime(microseconds: number): string {
  return microseconds < 1000 ? `${microseconds.toFixed(2)} µs` : `${(microseconds / 1000).toFixed(2)} ms`;
}

function childId(index: number): NodeIdentifier {
  return `_:m-${index}`;
}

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
        isPartOf: new Set(['_:c-1'])
      }));
    }
  });

  return controller;
}

const scenarios: readonly Scenario[] = [
  {
    // Baseline: no relationship involved.
    name: 'Insert and delete an unrelated node',
    setup: controller => () => {
      controller.edit(transaction =>
        transaction.upsert('_:new', () => ({ '@id': '_:new', '@type': new Set(['Message']) }))
      );
      controller.edit(transaction => transaction.delete('_:new'));
    }
  },
  {
    name: 'Insert and delete a child',
    setup: controller => () => {
      controller.edit(transaction =>
        transaction.upsert('_:new', () => ({
          '@id': '_:new',
          '@type': new Set(['Message']),
          isPartOf: new Set(['_:c-1'])
        }))
      );
      controller.edit(transaction => transaction.delete('_:new'));
    }
  },
  {
    name: 'Update a child in-place without changing relationship',
    setup: controller => {
      let value = 0;

      return () =>
        controller.edit(transaction =>
          transaction.upsert(childId(0), node => {
            node!['value'] = [value++];

            return node!;
          })
        );
    }
  },
  {
    name: 'Move a child to another parent and back in-place',
    setup: controller => () => {
      for (const [from, to] of [
        ['_:c-1', '_:c-2'],
        ['_:c-2', '_:c-1']
      ] as const) {
        controller.edit(transaction =>
          transaction.upsert(childId(0), node => {
            node!.isPartOf!.delete(from);
            node!.isPartOf!.add(to);

            return node!;
          })
        );
      }
    }
  },
  {
    name: 'Move a child to another parent and back (spread cloned with new Set)',
    setup: controller => () => {
      controller.edit(transaction =>
        transaction.upsert(childId(0), node => ({ ...node!, isPartOf: new Set(['_:c-2']) }))
      );
      controller.edit(transaction =>
        transaction.upsert(childId(0), node => ({ ...node!, isPartOf: new Set(['_:c-1']) }))
      );
    }
  },
  {
    name: 'Update the parent in-place without changing relationship',
    setup: controller => {
      let value = 0;

      return () =>
        controller.edit(transaction =>
          transaction.upsert('_:c-1', node => {
            node!['value'] = [value++];

            return node!;
          })
        );
    }
  },
  {
    name: 'Update the parent (spread cloned) without changing relationship',
    setup: controller => {
      let value = 0;

      return () =>
        controller.edit(transaction => transaction.upsert('_:c-1', node => ({ ...node!, value: [value++] })));
    }
  },
  {
    name: 'Parent adds and deletes a child in-place',
    setup: controller => () => {
      controller.edit(transaction =>
        transaction.upsert('_:c-1', node => {
          node!.hasPart!.add('_:c-2');

          return node!;
        })
      );
      controller.edit(transaction =>
        transaction.upsert('_:c-1', node => {
          node!.hasPart!.delete('_:c-2');

          return node!;
        })
      );
    }
  },
  {
    // Expected O(n): a replaced set must be validated and diffed.
    name: 'Parent replaces "hasPart" with a copy (expected O(n))',
    setup: controller => () =>
      controller.edit(transaction =>
        transaction.upsert('_:c-1', node => ({ ...node!, hasPart: new Set(node!.hasPart) }))
      )
  },
  {
    // Expected O(n): every child is detached from the parent, then restored by rollback.
    name: 'Parent clears "hasPart" in-place and roll back (expected O(n))',
    setup: controller => () => {
      try {
        controller.edit(transaction => {
          transaction.upsert('_:c-1', node => {
            node!.hasPart!.clear();

            return node!;
          });

          throw new Error('Artificial error');
        });
      } catch {}
    }
  },
  {
    name: 'Reference a non-existent parent and roll back',
    setup: controller => () => {
      try {
        controller.edit(transaction =>
          transaction.upsert(childId(0), node => {
            node!.isPartOf!.add('_:c-404');

            return node!;
          })
        );
      } catch {}
    }
  },
  {
    name: 'Modify a child and roll back',
    setup: controller => () => {
      try {
        controller.edit(transaction => {
          transaction.upsert(childId(0), node => {
            node!.isPartOf!.add('_:c-2');

            return node!;
          });

          throw new Error('Artificial error');
        });
      } catch {}
    }
  }
];

if (!globalThis.gc) {
  console.warn('Run with "node --expose-gc" for accurate memory measurements.\n');
}

console.log(`Node.js ${process.version}, ${DURATION_MS} ms per measurement, graph has N + 2 nodes.\n`);

for (const scenario of scenarios) {
  const rows: Record<string, Record<string, string>> = {};
  const times: number[] = [];
  const allocations: number[] = [];

  for (const size of SIZES) {
    const op = scenario.setup(createGraph(size));
    const time = measureTime(op);
    const allocation = measureAllocation(op);

    times.push(time);
    typeof allocation === 'number' && allocations.push(allocation);

    rows[`N = ${size}`] = { 'time/op': formatTime(time), 'alloc/op': formatBytes(allocation) };
  }

  rows['Complexity'] = {
    'time/op': estimateComplexity(times),
    'alloc/op': allocations.length === times.length ? estimateComplexity(allocations) : 'n/a'
  };

  console.log(scenario.name);
  console.table(rows);
}

_sink = undefined;
