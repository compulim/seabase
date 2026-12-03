import { Committable } from './Committable.ts';
import { commit, createCommittable2, draft, rollback, type Committable2, type Draft } from './Committable2.ts';

// Run with "npm run benchmark", environment variables:
// - BENCHMARK_DURATION_MS: duration of each measurement, defaults to 150.
// - BENCHMARK_SIZES: comma-separated number of properties of the object, defaults to "10,100,1000,10000".

type Bag = Record<string, unknown>;

type Implementation = {
  readonly name: string;
  create(initial: Bag): Bag;
  draft(committed: Bag): Bag;
  commit(draft: Bag): Bag;
  rollback(draft: Bag): Bag;
};

type Operation = { readonly op: () => unknown; readonly teardown?: (() => void) | undefined };

type Scenario = {
  readonly name: string;
  setup(implementation: Implementation, size: number): Operation;
};

const DURATION_MS = +(process.env['BENCHMARK_DURATION_MS'] || 150);
const SIZES = (process.env['BENCHMARK_SIZES'] || '10,100,1000,10000').split(',').map(size => +size);

const implementations: readonly Implementation[] = [
  {
    name: 'Committable',
    create: initial => new Committable(initial) as unknown as Bag,
    draft: committed => (committed as unknown as Committable).draft() as unknown as Bag,
    commit: draft => (draft as unknown as ReturnType<Committable['draft']>).commit() as unknown as Bag,
    rollback: draft => (draft as unknown as ReturnType<Committable['draft']>).rollback() as unknown as Bag
  },
  {
    name: 'Committable2',
    create: initial => createCommittable2(initial) as Bag,
    draft: committed => draft(committed as Committable2<Bag>),
    commit: draft => commit(draft as Draft<Bag>) as Bag,
    rollback: draft => rollback(draft as Draft<Bag>) as Bag
  },
  {
    // Baseline: immutable update by shallow cloning, the identity of the object changes on every commit.
    name: 'Spread clone',
    create: initial => Object.freeze({ ...initial }),
    draft: committed => ({ ...committed }),
    commit: draft => Object.freeze(draft),
    rollback: () => ({})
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
    name: 'Read 1 property on committed',
    setup: (implementation, size) => {
      const committed = implementation.create(createInitial(size));
      const key = `k${size >> 1}`;

      return { op: () => committed[key] };
    }
  },
  {
    name: 'Draft → set 1 property → commit',
    setup: (implementation, size) => {
      let committed = implementation.create(createInitial(size));
      let value = 0;

      return {
        op: () => {
          const draft = implementation.draft(committed);

          draft['k0'] = value++;

          return (committed = implementation.commit(draft));
        }
      };
    }
  },
  {
    name: 'Draft → set 1 property → rollback',
    setup: (implementation, size) => {
      const committed = implementation.create(createInitial(size));
      let value = 0;

      return {
        op: () => {
          const draft = implementation.draft(committed);

          draft['k0'] = value++;

          return implementation.rollback(draft);
        }
      };
    }
  },
  {
    name: 'Draft → set all N properties → commit',
    setup: (implementation, size) => {
      const keys = Object.keys(createInitial(size));
      let committed = implementation.create(createInitial(size));
      let value = 0;

      return {
        op: () => {
          const draft = implementation.draft(committed);

          for (const key of keys) {
            draft[key] = value++;
          }

          return (committed = implementation.commit(draft));
        }
      };
    }
  },
  {
    name: 'Draft → delete 1 → commit → draft → add 1 → commit',
    setup: (implementation, size) => {
      let committed = implementation.create(createInitial(size));

      return {
        op: () => {
          let draft = implementation.draft(committed);

          delete draft['k0'];
          committed = implementation.commit(draft);

          draft = implementation.draft(committed);
          draft['k0'] = 0;

          return (committed = implementation.commit(draft));
        }
      };
    }
  },
  {
    name: 'Read 1 unchanged property on draft (1 pending change)',
    setup: (implementation, size) => {
      const draft = implementation.draft(implementation.create(createInitial(size)));
      const key = `k${size - 1}`;

      draft['k0'] = -1;

      return { op: () => draft[key], teardown: () => implementation.rollback(draft) };
    }
  },
  {
    name: 'Object.keys() on draft (1 pending change)',
    setup: (implementation, size) => {
      const draft = implementation.draft(implementation.create(createInitial(size)));

      draft['k0'] = -1;

      return { op: () => Object.keys(draft), teardown: () => implementation.rollback(draft) };
    }
  },
  {
    name: 'JSON.stringify() on committed',
    setup: (implementation, size) => {
      const committed = implementation.create(createInitial(size));

      return { op: () => JSON.stringify(committed) };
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

/** Estimates the exponent "k" in O(n^k) using least squares regression on log-log scale. */
function estimateComplexity(sizes: readonly number[], times: readonly number[]): string {
  const xs = sizes.map(Math.log);
  const ys = times.map(Math.log);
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
  console.log('Spread clone is the baseline: immutable update by shallow cloning ({ ...object }) and freezing.\n');

  for (const scenario of scenarios) {
    const rows: Record<string, Record<string, string>> = {};
    const times = new Map<Implementation, number[]>(implementations.map(implementation => [implementation, []]));

    for (const size of SIZES) {
      const row: Record<string, string> = {};

      for (const implementation of implementations) {
        const { op, teardown } = scenario.setup(implementation, size);
        const time = measureTime(op);

        row[`${implementation.name} µs/op`] = formatMicroseconds(time);
        row[`${implementation.name} alloc/op`] = formatBytes(measureAllocation(op));

        times.get(implementation)?.push(time);
        teardown?.();
      }

      rows[`N = ${size}`] = row;
    }

    const complexityRow: Record<string, string> = {};

    for (const implementation of implementations) {
      complexityRow[`${implementation.name} µs/op`] = estimateComplexity(SIZES, times.get(implementation) || []);
    }

    rows['Complexity'] = complexityRow;

    console.log(scenario.name);
    console.table(rows);
  }

  const memoryRows: Record<string, Record<string, string>> = {};

  for (const size of SIZES) {
    const initial = createInitial(size);
    const keys = Object.keys(initial);
    const count = Math.max(10, Math.floor(200_000 / size));
    const row: Record<string, string> = {};

    for (const implementation of implementations) {
      row[`${implementation.name} committed`] = formatBytes(
        measureRetained(count, () => implementation.create(initial))
      );

      const committedList = Array.from({ length: count }, () => implementation.create(initial));
      let index = 0;

      // Retained memory of an open draft with all N properties changed, excluding the committed object.
      row[`${implementation.name} draft (N changes)`] = formatBytes(
        measureRetained(count, () => {
          const draft = implementation.draft(committedList[index++] as Bag);

          for (const key of keys) {
            draft[key] = -1;
          }

          return draft;
        })
      );
    }

    memoryRows[`N = ${size}`] = row;
  }

  console.log('Retained memory per instance');
  console.table(memoryRows);

  _sink = undefined;
}

main();
