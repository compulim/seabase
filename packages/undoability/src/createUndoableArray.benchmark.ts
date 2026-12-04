import { createUndoableArray, type UndoableArray } from './createUndoableArray.ts';
import { measureRetained, printHeader, runRetainedMemory, runScenarios, type Scenario } from './helper.benchmark.ts';
import * as Symbol from './symbol.ts';

// Run with "npm run benchmark:array", environment variables:
// - BENCHMARK_DURATION_MS: duration of each measurement, defaults to 150.
// - BENCHMARK_SIZES: comma-separated number of elements in the array, defaults to "10,100,1000,10000".

type Implementation = {
  readonly name: string;
  create(initial: readonly number[]): number[];
  /** Returns the array to use afterward, the identity may change. */
  commit(array: number[]): number[];
  /** Returns the array to use afterward, the identity may change. */
  rollback(array: number[]): number[];
};

// Snapshots of the baseline implementation, only used by this benchmark.
const snapshots = new WeakMap<number[], number[]>();

const implementations: readonly Implementation[] = [
  {
    name: 'createUndoableArray',
    create: initial => createUndoableArray(initial),
    commit: array => ((array as UndoableArray<number>)[Symbol.checkpoint](), array),
    rollback: array => ((array as UndoableArray<number>)[Symbol.restore](), array)
  },
  {
    // Baseline: mutable array with a snapshot by spread clone, the identity of the array changes on every rollback.
    name: 'Spread clone',
    create: initial => {
      const array = [...initial];

      snapshots.set(array, [...array]);

      return array;
    },
    commit: array => {
      snapshots.set(array, [...array]);

      return array;
    },
    rollback: array => {
      const snapshot = snapshots.get(array) as number[];
      const restored = [...snapshot];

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
    name: 'Create from N elements',
    setup: (implementation, size) => {
      const initial = createInitial(size);

      return { op: () => implementation.create(initial) };
    }
  },
  {
    name: 'Read 1 element (1 pending change)',
    setup: (implementation, size) => {
      const array = implementation.create(createInitial(size));
      const index = size >> 1;

      array[0] = -1;

      return { op: () => array[index] };
    }
  },
  {
    name: 'Set 1 → commit',
    setup: (implementation, size) => {
      let array = implementation.create(createInitial(size));
      let value = 0;

      return {
        op: () => {
          array[0] = value++;

          return (array = implementation.commit(array));
        }
      };
    }
  },
  {
    name: 'Set 1 → rollback',
    setup: (implementation, size) => {
      let array = implementation.create(createInitial(size));

      return {
        op: () => {
          array[0] = -1;

          return (array = implementation.rollback(array));
        }
      };
    }
  },
  {
    name: 'push() 1 → commit → pop() 1 → commit',
    setup: (implementation, size) => {
      let array = implementation.create(createInitial(size));

      return {
        op: () => {
          array.push(-1);
          array = implementation.commit(array);
          array.pop();

          return (array = implementation.commit(array));
        }
      };
    }
  },
  {
    name: 'push() 1 → rollback',
    setup: (implementation, size) => {
      let array = implementation.create(createInitial(size));

      return {
        op: () => {
          array.push(-1);

          return (array = implementation.rollback(array));
        }
      };
    }
  },
  {
    name: 'pop() 1 → rollback',
    setup: (implementation, size) => {
      let array = implementation.create(createInitial(size));

      return {
        op: () => {
          array.pop();

          return (array = implementation.rollback(array));
        }
      };
    }
  },
  {
    name: 'unshift() 1 → rollback',
    setup: (implementation, size) => {
      let array = implementation.create(createInitial(size));

      return {
        op: () => {
          array.unshift(-1);

          return (array = implementation.rollback(array));
        }
      };
    }
  },
  {
    name: 'Set N → commit',
    setup: (implementation, size) => {
      let array = implementation.create(createInitial(size));
      let value = 0;

      return {
        op: () => {
          for (let index = 0; index < size; index++) {
            array[index] = value++;
          }

          return (array = implementation.commit(array));
        }
      };
    }
  },
  {
    name: 'Iterate (1 pending change)',
    setup: (implementation, size) => {
      const array = implementation.create(createInitial(size));

      array[0] = -1;

      return {
        op: () => {
          let sum = 0;

          for (const value of array) {
            sum += value;
          }

          return sum;
        }
      };
    }
  },
  {
    name: 'map() (1 pending change)',
    setup: (implementation, size) => {
      const array = implementation.create(createInitial(size));

      array[0] = -1;

      return { op: () => array.map(value => value + 1) };
    }
  }
];

printHeader('Spread clone is the baseline: mutable array with a snapshot by spread clone ([...array]).');
runScenarios(implementations, scenarios);
runRetainedMemory(implementations, (implementation, size, count) => {
  const initial = createInitial(size);
  const arrays = Array.from({ length: count }, () => implementation.create(initial));
  let index = 0;

  return {
    committed: measureRetained(count, () => implementation.create(initial)),
    // Retained memory of N pending changes, excluding the array itself.
    'N pending changes': measureRetained(count, () => {
      const array = arrays[index++] as number[];

      for (let elementIndex = 0; elementIndex < size; elementIndex++) {
        array[elementIndex] = -elementIndex;
      }

      return array;
    })
  };
});
