import { createUndoable, type Undoable } from './createUndoable.ts';
import * as Symbol from './symbol.ts';

// Run with "npm run benchmark", environment variables:
// - BENCHMARK_DURATION_MS: duration of each measurement, defaults to 150.
// - BENCHMARK_SIZES: comma-separated number of properties of the object, defaults to "10,100,1000,10000".

type Bag = Record<string, unknown>;

type Implementation = {
  readonly name: string;
  create(initial: Bag): Bag;
  /** Returns the object to use afterward, the identity may change. */
  commit(object: Bag): Bag;
  /** Returns the object to use afterward, the identity may change. */
  rollback(object: Bag): Bag;
};

type Operation = { readonly op: () => unknown; readonly teardown?: (() => void) | undefined };

type Scenario = {
  readonly name: string;
  setup(implementation: Implementation, size: number): Operation;
};

const DURATION_MS = +(process.env['BENCHMARK_DURATION_MS'] || 150);
const SIZES = (process.env['BENCHMARK_SIZES'] || '10,100,1000,10000').split(',').map(size => +size);

// Snapshots of the baseline implementation, only used by this benchmark.
const snapshots = new WeakMap<Bag, Bag>();

const implementations: readonly Implementation[] = [
  {
    name: 'createUndoable',
    create: initial => createUndoable(initial) as Bag,
    commit: object => ((object as Undoable<Bag>)[Symbol.checkpoint](), object),
    rollback: object => ((object as Undoable<Bag>)[Symbol.restore](), object)
  },
  {
    // Baseline: mutable object with a snapshot by shallow cloning, the identity of the object changes on every rollback.
    name: 'Spread snapshot',
    create: initial => {
      const object = { ...initial };

      snapshots.set(object, { ...initial });

      return object;
    },
    commit: object => {
      snapshots.set(object, { ...object });

      return object;
    },
    rollback: object => {
      const snapshot = snapshots.get(object) as Bag;
      const restored = { ...snapshot };

      snapshots.set(restored, snapshot);

      return restored;
    }
  }
];

function createInitial(size: number): Bag {
  const initial: Bag = {};

  for (let index = 0; index < size; index++) {
    initial[`k${index}`] = index;
  }

  return initial;
}

const scenarios: readonly Scenario[] = [
  {
    name: 'Create from N properties',
    setup: (implementation, size) => {
      const initial = createInitial(size);

      return { op: () => implementation.create(initial) };
    }
  },
  {
    name: 'Read 1 property (no pending change)',
    setup: (implementation, size) => {
      const object = implementation.create(createInitial(size));
      const key = `k${size >> 1}`;

      return { op: () => object[key] };
    }
  },
  {
    name: 'Read 1 changed property (1 pending change)',
    setup: (implementation, size) => {
      const object = implementation.create(createInitial(size));

      object['k0'] = -1;

      return { op: () => object['k0'] };
    }
  },
  {
    name: 'Read 1 unchanged property (1 pending change)',
    setup: (implementation, size) => {
      const object = implementation.create(createInitial(size));
      const key = `k${size - 1}`;

      object['k0'] = -1;

      return { op: () => object[key] };
    }
  },
  {
    name: 'Set 1 property → commit',
    setup: (implementation, size) => {
      let object = implementation.create(createInitial(size));
      let value = 0;

      return {
        op: () => {
          object['k0'] = value++;

          return (object = implementation.commit(object));
        }
      };
    }
  },
  {
    name: 'Set 1 property → rollback',
    setup: (implementation, size) => {
      let object = implementation.create(createInitial(size));
      let value = 0;

      return {
        op: () => {
          object['k0'] = value++;

          return (object = implementation.rollback(object));
        }
      };
    }
  },
  {
    name: 'Set all N properties → commit',
    setup: (implementation, size) => {
      const keys = Object.keys(createInitial(size));
      let object = implementation.create(createInitial(size));
      let value = 0;

      return {
        op: () => {
          for (const key of keys) {
            object[key] = value++;
          }

          return (object = implementation.commit(object));
        }
      };
    }
  },
  {
    name: 'Delete 1 → commit → add 1 → commit',
    setup: (implementation, size) => {
      let object = implementation.create(createInitial(size));

      return {
        op: () => {
          delete object['k0'];
          object = implementation.commit(object);

          object['k0'] = 0;

          return (object = implementation.commit(object));
        }
      };
    }
  },
  {
    name: 'Object.keys() (1 pending change)',
    setup: (implementation, size) => {
      const object = implementation.create(createInitial(size));

      object['k0'] = -1;

      return { op: () => Object.keys(object) };
    }
  },
  {
    name: 'Object.keys() (1 pending new key)',
    setup: (implementation, size) => {
      const object = implementation.create(createInitial(size));

      object['new'] = -1;

      return { op: () => Object.keys(object) };
    }
  },
  {
    name: 'JSON.stringify() (no pending change)',
    setup: (implementation, size) => {
      const object = implementation.create(createInitial(size));

      return { op: () => JSON.stringify(object) };
    }
  }
];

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

// Allocations below this are within the noise of process.memoryUsage() and treated as constant.
const MEMORY_FLOOR_BYTES = 64;

/** Returns approximated bytes allocated per operation, the young generation should be large enough to avoid GC. */
function measureAllocation(op: () => unknown): number | undefined {
  collectGarbage();

  let before = process.memoryUsage().heapUsed;

  _sink = op();

  // Keep the total allocation of the batch at around 4 MB.
  const probe = Math.max(process.memoryUsage().heapUsed - before, 64);
  const count = Math.max(1, Math.min(10_000, Math.floor(4_000_000 / probe)));

  collectGarbage();
  before = process.memoryUsage().heapUsed;

  for (let index = 0; index < count; index++) {
    _sink = op();
  }

  const allocated = (process.memoryUsage().heapUsed - before) / count;

  // A negative number means GC ran during the measurement.
  return allocated >= 0 ? allocated : undefined;
}

/** Returns retained bytes per instance. */
function measureRetained(count: number, create: () => unknown): number {
  const instances: unknown[] = new Array(count);

  collectGarbage();

  const before = process.memoryUsage().heapUsed;

  for (let index = 0; index < count; index++) {
    instances[index] = create();
  }

  collectGarbage();

  const retained = (process.memoryUsage().heapUsed - before) / count;

  _sink = instances;

  return retained;
}

/**
 * Estimates the exponent "k" in O(n^k) using least squares regression on log-log scale.
 *
 * Unmeasured values (`undefined`) are skipped. Values are clamped to `floor` to avoid noise from near-zero measurements.
 */
function estimateComplexity(
  sizes: readonly number[],
  values: readonly (number | undefined)[],
  floor: number = Number.MIN_VALUE
): string {
  const points = sizes.flatMap((size, index) => {
    const value = values[index];

    return typeof value === 'number' ? [[Math.log(size), Math.log(Math.max(value, floor))] as const] : [];
  });

  if (points.length < 2) {
    return 'n/a';
  }

  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const meanX = xs.reduce((sum, x) => sum + x, 0) / xs.length;
  const meanY = ys.reduce((sum, y) => sum + y, 0) / ys.length;
  let numerator = 0;
  let denominator = 0;

  for (let index = 0; index < xs.length; index++) {
    numerator += ((xs[index] as number) - meanX) * ((ys[index] as number) - meanY);
    denominator += ((xs[index] as number) - meanX) ** 2;
  }

  const slope = denominator ? numerator / denominator : 0;
  const label = slope < 0.15 ? 'O(1)' : slope < 0.6 ? 'O(log n)' : slope < 1.3 ? 'O(n)' : 'O(n^k), k > 1';

  return `${label} (n^${slope.toFixed(2)})`;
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

function formatMicroseconds(microseconds: number): string {
  return microseconds >= 100
    ? microseconds.toFixed(0)
    : microseconds >= 1
      ? microseconds.toFixed(2)
      : microseconds.toFixed(4);
}

function main(): void {
  if (!globalThis.gc) {
    console.warn('Run with "node --expose-gc" for accurate memory measurements.\n');
  }

  console.log(`Node.js ${process.version}, ${DURATION_MS} ms per measurement, N = ${SIZES.join(', ')}.`);
  console.log('Spread snapshot is the baseline: mutable object with a snapshot by shallow cloning ({ ...object }).\n');

  for (const scenario of scenarios) {
    const rows: Record<string, Record<string, string>> = {};
    const times = new Map<Implementation, number[]>(implementations.map(implementation => [implementation, []]));
    const allocations = new Map<Implementation, (number | undefined)[]>(
      implementations.map(implementation => [implementation, []])
    );

    for (const size of SIZES) {
      const row: Record<string, string> = {};

      for (const implementation of implementations) {
        const { op, teardown } = scenario.setup(implementation, size);
        const time = measureTime(op);
        const allocation = measureAllocation(op);

        row[`${implementation.name} µs/op`] = formatMicroseconds(time);
        row[`${implementation.name} alloc/op`] = formatBytes(allocation);

        times.get(implementation)?.push(time);
        allocations.get(implementation)?.push(allocation);
        teardown?.();
      }

      rows[`N = ${size}`] = row;
    }

    const complexityRow: Record<string, string> = {};

    for (const implementation of implementations) {
      complexityRow[`${implementation.name} µs/op`] = estimateComplexity(SIZES, times.get(implementation) || []);
      complexityRow[`${implementation.name} alloc/op`] = estimateComplexity(
        SIZES,
        allocations.get(implementation) || [],
        MEMORY_FLOOR_BYTES
      );
    }

    rows['Complexity'] = complexityRow;

    console.log(scenario.name);
    console.table(rows);
  }

  const memoryRows: Record<string, Record<string, string>> = {};
  const retainedBytes = new Map<string, number[]>();
  const record = (column: string, bytes: number): string => {
    retainedBytes.has(column) || retainedBytes.set(column, []);
    retainedBytes.get(column)?.push(bytes);

    return formatBytes(bytes);
  };

  for (const size of SIZES) {
    const initial = createInitial(size);
    const keys = Object.keys(initial);
    const count = Math.max(10, Math.floor(200_000 / size));
    const row: Record<string, string> = {};

    for (const implementation of implementations) {
      row[`${implementation.name} committed`] = record(
        `${implementation.name} committed`,
        measureRetained(count, () => implementation.create(initial))
      );

      const objects = Array.from({ length: count }, () => implementation.create(initial));
      let index = 0;

      // Retained memory of N pending changes, excluding the object itself.
      row[`${implementation.name} N pending changes`] = record(
        `${implementation.name} N pending changes`,
        measureRetained(count, () => {
          const object = objects[index++] as Bag;

          for (const key of keys) {
            object[key] = -1;
          }

          return object;
        })
      );
    }

    memoryRows[`N = ${size}`] = row;
  }

  const memoryComplexityRow: Record<string, string> = {};

  for (const [column, bytes] of retainedBytes) {
    memoryComplexityRow[column] = estimateComplexity(SIZES, bytes, MEMORY_FLOOR_BYTES);
  }

  memoryRows['Complexity'] = memoryComplexityRow;

  console.log('Retained memory per instance');
  console.table(memoryRows);

  _sink = undefined;
}

main();
