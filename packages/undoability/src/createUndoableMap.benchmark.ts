import { createUndoableMap, type UndoableMap } from './createUndoableMap.ts';
import { createUndoableUnorderedMap, type UndoableUnorderedMap } from './createUndoableUnorderedMap.ts';
import { measureRetained, printHeader, runRetainedMemory, runScenarios, type Scenario } from './helper.benchmark.ts';
import * as Symbol from './symbol.ts';

// Run with "npm run benchmark:map", environment variables:
// - BENCHMARK_DURATION_MS: duration of each measurement, defaults to 150.
// - BENCHMARK_SIZES: comma-separated number of entries in the map, defaults to "10,100,1000,10000".

type Implementation = {
  readonly name: string;
  create(initial: Iterable<readonly [number, number]>): Map<number, number>;
  /** Returns the map to use afterward, the identity may change. */
  commit(map: Map<number, number>): Map<number, number>;
  /** Returns the map to use afterward, the identity may change. */
  rollback(map: Map<number, number>): Map<number, number>;
};

// Snapshots of the baseline implementation, only used by this benchmark.
const snapshots = new WeakMap<Map<number, number>, Map<number, number>>();

const implementations: readonly Implementation[] = [
  {
    name: 'createUndoableMap',
    create: initial => createUndoableMap(initial),
    commit: map => ((map as UndoableMap<number, number>)[Symbol.checkpoint](), map),
    rollback: map => ((map as UndoableMap<number, number>)[Symbol.restore](), map)
  },
  {
    name: 'createUndoableUnorderedMap',
    create: initial => createUndoableUnorderedMap(initial),
    commit: map => ((map as UndoableUnorderedMap<number, number>)[Symbol.checkpoint](), map),
    rollback: map => ((map as UndoableUnorderedMap<number, number>)[Symbol.restore](), map)
  },
  {
    // Baseline: mutable Map with a snapshot by copying, the identity of the map changes on every rollback.
    name: 'Copy snapshot',
    create: initial => {
      const map = new Map(initial);

      snapshots.set(map, new Map(map));

      return map;
    },
    commit: map => {
      snapshots.set(map, new Map(map));

      return map;
    },
    rollback: map => {
      const snapshot = snapshots.get(map) as Map<number, number>;
      const restored = new Map(snapshot);

      snapshots.set(restored, snapshot);

      return restored;
    }
  }
];

function createInitial(size: number): [number, number][] {
  return Array.from({ length: size }, (_, index) => [index, index]);
}

const scenarios: readonly Scenario<Implementation>[] = [
  {
    name: 'Create from N entries',
    setup: (implementation, size) => {
      const initial = createInitial(size);

      return { op: () => implementation.create(initial) };
    }
  },
  {
    name: 'get() (no pending change)',
    setup: (implementation, size) => {
      const map = implementation.create(createInitial(size));
      const value = size >> 1;

      return { op: () => map.get(value) };
    }
  },
  {
    name: 'get() (1 pending change)',
    setup: (implementation, size) => {
      const map = implementation.create(createInitial(size));
      const value = size >> 1;

      map.set(-1, -1);

      return { op: () => map.get(value) };
    }
  },
  {
    name: 'Set 1 → commit',
    setup: (implementation, size) => {
      let map = implementation.create(createInitial(size));
      let value = size;

      return {
        op: () => {
          map.set(value, value++);

          return (map = implementation.commit(map));
        }
      };
    }
  },
  {
    name: 'Set 1 → rollback',
    setup: (implementation, size) => {
      let map = implementation.create(createInitial(size));

      return {
        op: () => {
          map.set(-1, -1);

          return (map = implementation.rollback(map));
        }
      };
    }
  },
  {
    name: 'Delete 1 → rollback',
    setup: (implementation, size) => {
      let map = implementation.create(createInitial(size));

      return {
        op: () => {
          map.delete(0);

          return (map = implementation.rollback(map));
        }
      };
    }
  },
  {
    name: 'Delete 1 → commit → add 1 → commit',
    setup: (implementation, size) => {
      let map = implementation.create(createInitial(size));

      return {
        op: () => {
          map.delete(0);
          map = implementation.commit(map);

          map.set(0, 0);

          return (map = implementation.commit(map));
        }
      };
    }
  },
  {
    name: 'Set N → commit → delete N → commit',
    setup: (implementation, size) => {
      const values = createInitial(size).map(([value]) => value + size);
      let map = implementation.create(createInitial(size));

      return {
        op: () => {
          for (const value of values) {
            map.set(value, value);
          }

          map = implementation.commit(map);

          for (const value of values) {
            map.delete(value);
          }

          return (map = implementation.commit(map));
        }
      };
    }
  },
  {
    name: 'Update 1 → rollback',
    setup: (implementation, size) => {
      let map = implementation.create(createInitial(size));

      return {
        op: () => {
          map.set(0, -1);

          return (map = implementation.rollback(map));
        }
      };
    }
  },
  {
    name: 'Iterate (1 pending change)',
    setup: (implementation, size) => {
      const map = implementation.create(createInitial(size));

      map.set(-1, -1);

      return {
        op: () => {
          let sum = 0;

          for (const [, value] of map) {
            sum += value;
          }

          return sum;
        }
      };
    }
  }
];

printHeader('Copy snapshot is the baseline: mutable Map with a snapshot by copying (new Map(map)).');
runScenarios(implementations, scenarios);
runRetainedMemory(implementations, (implementation, size, count) => {
  const initial = createInitial(size);
  const values = initial.map(([value]) => value + size);
  const maps = Array.from({ length: count }, () => implementation.create(initial));
  let index = 0;

  return {
    committed: measureRetained(count, () => implementation.create(initial)),
    // Retained memory of N pending additions, excluding the map itself.
    'N pending changes': measureRetained(count, () => {
      const map = maps[index++] as Map<number, number>;

      for (const value of values) {
        map.set(value, value);
      }

      return map;
    })
  };
});
