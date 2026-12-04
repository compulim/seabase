import { createUndoableSet, type UndoableSet } from './createUndoableSet.ts';
import { measureRetained, printHeader, runRetainedMemory, runScenarios, type Scenario } from './helper.benchmark.ts';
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

const scenarios: readonly Scenario<Implementation>[] = [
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

printHeader('Copy snapshot is the baseline: mutable Set with a snapshot by copying (new Set(set)).');
runScenarios(implementations, scenarios);
runRetainedMemory(implementations, (implementation, size, count) => {
  const initial = createInitial(size);
  const values = initial.map(value => value + size);
  const sets = Array.from({ length: count }, () => implementation.create(initial));
  let index = 0;

  return {
    committed: measureRetained(count, () => implementation.create(initial)),
    // Retained memory of N pending additions, excluding the set itself.
    'N pending changes': measureRetained(count, () => {
      const set = sets[index++] as Set<number>;

      for (const value of values) {
        set.add(value);
      }

      return set;
    })
  };
});
