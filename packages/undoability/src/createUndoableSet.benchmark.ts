import { createUndoableSet, type UndoableSet } from './createUndoableSet.ts';
import * as Symbol from './symbol.ts';

// Run with "npm run benchmark:set", environment variables:
// - BENCHMARK_DURATION_MS: duration of each measurement, defaults to 150.
// - BENCHMARK_SIZES: comma-separated number of values in the set, defaults to "10,100,1000,10000".

type Implementation = {
  readonly name: string;
  create(initial: Iterable<number>): Set<number>;
  /** Returns the set to use afterward, the identity may change. */
  commit(set: Set<number>): Set<number>;
  /** Returns the set to use afterward, the identity may change. */
  rollback(set: Set<number>): Set<number>;
};

type Operation = { readonly op: () => unknown; readonly teardown?: (() => void) | undefined };

type Scenario = {
  readonly name: string;
  setup(implementation: Implementation, size: number): Operation;
};

const DURATION_MS = +(process.env['BENCHMARK_DURATION_MS'] || 150);
const SIZES = (process.env['BENCHMARK_SIZES'] || '10,100,1000,10000').split(',').map(size => +size);

// Snapshots of the baseline implementation, only used by this benchmark.
const snapshots = new WeakMap<Set<number>, Set<number>>();

const implementations: readonly Implementation[] = [
  {
    name: 'createUndoableSet',
    create: initial => createUndoableSet(initial),
    commit: set => ((set as UndoableSet<number>)[Symbol.checkpoint](), set),
    rollback: set => ((set as UndoableSet<number>)[Symbol.restore](), set)
  },
  {
    // Baseline: mutable Set with a snapshot by copying, the identity of the set changes on every rollback.
    name: 'Copy snapshot',
    create: initial => {
      const set = new Set(initial);

      snapshots.set(set, new Set(set));

      return set;
    },
    commit: set => {
      snapshots.set(set, new Set(set));

      return set;
    },
    rollback: set => {
      const snapshot = snapshots.get(set) as Set<number>;
      const restored = new Set(snapshot);

      snapshots.set(restored, snapshot);

      return restored;
    }
  }
];

function createInitial(size: number): number[] {
  return Array.from({ length: size }, (_, index) => index);
}

const scenarios: readonly Scenario[] = [
  {
    name: 'Create from N values',
    setup: (implementation, size) => {
      const initial = createInitial(size);

      return { op: () => implementation.create(initial) };
    }
  },
  {
    name: 'has() (no pending change)',
    setup: (implementation, size) => {
      const set = implementation.create(createInitial(size));
      const value = size >> 1;

      return { op: () => set.has(value) };
    }
  },
  {
    name: 'has() (1 pending change)',
    setup: (implementation, size) => {
      const set = implementation.create(createInitial(size));
      const value = size >> 1;

      set.add(-1);

      return { op: () => set.has(value) };
    }
  },
  {
    name: 'Add 1 → commit',
    setup: (implementation, size) => {
      let set = implementation.create(createInitial(size));
      let value = size;

      return {
        op: () => {
          set.add(value++);

          return (set = implementation.commit(set));
        }
      };
    }
  },
  {
    name: 'Add 1 → rollback',
    setup: (implementation, size) => {
      let set = implementation.create(createInitial(size));

      return {
        op: () => {
          set.add(-1);

          return (set = implementation.rollback(set));
        }
      };
    }
  },
  {
    name: 'Delete 1 → rollback',
    setup: (implementation, size) => {
      let set = implementation.create(createInitial(size));

      return {
        op: () => {
          set.delete(0);

          return (set = implementation.rollback(set));
        }
      };
    }
  },
  {
    name: 'Delete 1 → commit → add 1 → commit',
    setup: (implementation, size) => {
      let set = implementation.create(createInitial(size));

      return {
        op: () => {
          set.delete(0);
          set = implementation.commit(set);

          set.add(0);

          return (set = implementation.commit(set));
        }
      };
    }
  },
  {
    name: 'Add N → commit → delete N → commit',
    setup: (implementation, size) => {
      const values = createInitial(size).map(value => value + size);
      let set = implementation.create(createInitial(size));

      return {
        op: () => {
          for (const value of values) {
            set.add(value);
          }

          set = implementation.commit(set);

          for (const value of values) {
            set.delete(value);
          }

          return (set = implementation.commit(set));
        }
      };
    }
  },
  {
    name: 'Iterate (1 pending change)',
    setup: (implementation, size) => {
      const set = implementation.create(createInitial(size));

      set.add(-1);

      return {
        op: () => {
          let sum = 0;

          for (const value of set) {
            sum += value;
          }

          return sum;
        }
      };
    }
  },
  {
    name: 'union() (1 pending change)',
    setup: (implementation, size) => {
      const set = implementation.create(createInitial(size));
      const other = new Set([-2, 0]);

      set.add(-1);

      return { op: () => set.union(other) };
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
  console.log('Copy snapshot is the baseline: mutable Set with a snapshot by copying (new Set(set)).\n');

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
    const values = initial.map(value => value + size);
    const count = Math.max(10, Math.floor(200_000 / size));
    const row: Record<string, string> = {};

    for (const implementation of implementations) {
      row[`${implementation.name} committed`] = record(
        `${implementation.name} committed`,
        measureRetained(count, () => implementation.create(initial))
      );

      const sets = Array.from({ length: count }, () => implementation.create(initial));
      let index = 0;

      // Retained memory of N pending additions, excluding the set itself.
      row[`${implementation.name} N pending changes`] = record(
        `${implementation.name} N pending changes`,
        measureRetained(count, () => {
          const set = sets[index++] as Set<number>;

          for (const value of values) {
            set.add(value);
          }

          return set;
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
