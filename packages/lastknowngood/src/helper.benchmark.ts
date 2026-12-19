// Shared helpers of benchmarks, environment variables:
// - BENCHMARK_DURATION_MS: duration of each measurement, defaults to 150.
// - BENCHMARK_SIZES: comma-separated sizes (N) to measure, defaults to "10,100,1000,10000".

type Operation = {
  /**
   * Maximum number of consecutive `op()` calls before `reset()` is called. Defaults to unlimited.
   *
   * Use with `reset()` to keep the state steady, e.g. undo changes made by `op()`.
   */
  readonly maxBatchSize?: number | undefined;
  readonly op: () => unknown;
  /** Called after a batch of `op()` calls, excluded from measurements. */
  readonly reset?: (() => void) | undefined;
  readonly teardown?: (() => void) | undefined;
};

type Scenario<I> = {
  readonly name: string;
  setup(implementation: I, size: number): Operation;
};

type NamedImplementation = { readonly name: string };

const DURATION_MS = +(process.env['BENCHMARK_DURATION_MS'] || 150);
const SIZES = (process.env['BENCHMARK_SIZES'] || '10,100,1000,10000').split(',').map(size => +size);

let _sink: unknown;

function collectGarbage(): void {
  globalThis.gc?.();
  globalThis.gc?.();
}

/** Milliseconds spent by a pair of `performance.now()` calls, subtracted from every batch. */
const TIMER_OVERHEAD_MS = (() => {
  const count = 100_000;
  const start = performance.now();

  for (let index = 0; index < count; index++) {
    performance.now();
  }

  return (performance.now() - start) / count;
})();

/** Returns microseconds per operation. */
function measureTime(op: () => unknown, maxBatchSize: number = Infinity, reset?: (() => void) | undefined): number {
  let batch = 1;
  let elapsed = 0;
  let count = 0;

  // Warm up and find a batch size which takes about 1 ms.
  for (const start = performance.now(); performance.now() - start < DURATION_MS / 3;) {
    const batchStart = performance.now();

    for (let index = 0; index < batch; index++) {
      _sink = op();
    }

    performance.now() - batchStart < 1 && batch < maxBatchSize && (batch = Math.min(batch * 2, maxBatchSize));
    reset?.();
  }

  for (let total = 0; total < DURATION_MS;) {
    const totalStart = performance.now();
    const start = performance.now();

    for (let index = 0; index < batch; index++) {
      _sink = op();
    }

    elapsed += Math.max(0, performance.now() - start - TIMER_OVERHEAD_MS);
    count += batch;
    reset?.();
    total += performance.now() - totalStart;
  }

  return (elapsed * 1000) / count;
}

// Allocations below this are within the noise of process.memoryUsage() and treated as constant.
const MEMORY_FLOOR_BYTES = 64;

/** Bytes allocated by a pair of `process.memoryUsage()` calls, subtracted from every batch. */
const MEMORY_USAGE_OVERHEAD_BYTES = (() => {
  const count = 1_000;

  collectGarbage();

  const start = process.memoryUsage().heapUsed;

  for (let index = 0; index < count; index++) {
    process.memoryUsage();
  }

  return Math.max(0, (process.memoryUsage().heapUsed - start) / count);
})();

/** Returns approximated bytes allocated per operation, the young generation should be large enough to avoid GC. */
function measureAllocation(
  op: () => unknown,
  maxBatchSize: number = Infinity,
  reset?: (() => void) | undefined
): number | undefined {
  collectGarbage();

  let before = process.memoryUsage().heapUsed;

  _sink = op();

  // Keep the total allocation of the batch at around 4 MB.
  const probe = Math.max(process.memoryUsage().heapUsed - before, 64);
  const count = Math.max(1, Math.min(10_000, Math.floor(4_000_000 / probe)));
  let allocated = 0;

  reset?.();
  collectGarbage();

  // Allocations made by reset() are excluded.
  for (let remaining = count; remaining > 0; remaining -= maxBatchSize) {
    before = process.memoryUsage().heapUsed;

    for (let index = 0; index < Math.min(remaining, maxBatchSize); index++) {
      _sink = op();
    }

    allocated += process.memoryUsage().heapUsed - before - MEMORY_USAGE_OVERHEAD_BYTES;
    reset?.();
  }

  allocated /= count;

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

/** Prints the environment and the description of the baseline. */
function printHeader(baseline: string): void {
  if (!globalThis.gc) {
    console.warn('Run with "node --expose-gc" for accurate memory measurements.\n');
  }

  console.log(`Node.js ${process.version}, ${DURATION_MS} ms per measurement, N = ${SIZES.join(', ')}.`);
  console.log(`${baseline}\n`);
}

/** Measures time and allocation per operation of every scenario, prints a table for each scenario. */
function runScenarios<I extends NamedImplementation>(
  implementations: readonly I[],
  scenarios: readonly Scenario<I>[]
): void {
  for (const scenario of scenarios) {
    const rows: Record<string, Record<string, string>> = {};
    const times = new Map<I, number[]>(implementations.map(implementation => [implementation, []]));
    const allocations = new Map<I, (number | undefined)[]>(implementations.map(implementation => [implementation, []]));

    for (const size of SIZES) {
      const row: Record<string, string> = {};

      for (const implementation of implementations) {
        const { maxBatchSize, op, reset, teardown } = scenario.setup(implementation, size);
        const time = measureTime(op, maxBatchSize, reset);
        const allocation = measureAllocation(op, maxBatchSize, reset);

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
}

/**
 * Measures retained memory per instance, prints a table.
 *
 * `measure` is called for every size and implementation, it returns retained bytes per instance keyed by column name,
 * use `measureRetained()` with `count` instances.
 */
function runRetainedMemory<I extends NamedImplementation>(
  implementations: readonly I[],
  measure: (implementation: I, size: number, count: number) => Record<string, number>
): void {
  const memoryRows: Record<string, Record<string, string>> = {};
  const retainedBytes = new Map<string, number[]>();

  for (const size of SIZES) {
    const count = Math.max(10, Math.floor(200_000 / size));
    const row: Record<string, string> = {};

    for (const implementation of implementations) {
      for (const [name, bytes] of Object.entries(measure(implementation, size, count))) {
        const column = `${implementation.name} ${name}`;

        retainedBytes.has(column) || retainedBytes.set(column, []);
        retainedBytes.get(column)?.push(bytes);
        row[column] = formatBytes(bytes);
      }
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

export {
  DURATION_MS,
  estimateComplexity,
  formatBytes,
  formatMicroseconds,
  measureAllocation,
  measureRetained,
  measureTime,
  MEMORY_FLOOR_BYTES,
  printHeader,
  runRetainedMemory,
  runScenarios,
  SIZES,
  type Operation,
  type Scenario
};
