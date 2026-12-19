import { LastKnownGoodArray } from './Array.ts';
import { checkpoint, restore, type CheckpointTarget } from './checkpoint.ts';
import { measureRetained, printHeader, runRetainedMemory, runScenarios, type Scenario } from './helper.benchmark.ts';
import { OrderedMap, StrictOrderedMap, UnorderedMap } from './Map.ts';
import { OrderedSet, StrictOrderedSet, UnorderedSet } from './Set.ts';

// Run with "npm run benchmark", environment variables:
// - BENCHMARK_DURATION_MS: duration of each measurement, defaults to 150.
// - BENCHMARK_SIZES: comma-separated number of items, defaults to "10,100,1000,10000".

/** A checkpointable container, the baseline may replace the underlying object on write and restore. */
type Handle<T> = {
  /** Returns the object for reading. */
  read(): T;
  /** Returns the object for writing. */
  write(): T;
  checkpoint(): void;
  restore(): void;
};

type Implementation<T, I> = {
  readonly name: string;
  create(initial: I): Handle<T>;
};

/** Creates a handle of this package. */
function createLastKnownGoodHandle<T extends CheckpointTarget>(target: T): Handle<T> {
  return {
    checkpoint: () => checkpoint(target),
    read: () => target,
    restore: () => restore(target),
    write: () => target
  };
}

/**
 * Creates a baseline handle using `Object.freeze()`: checkpoint freezes the current object, the first write after
 * checkpoint copies it (copy-on-write), restore swaps back to the frozen object.
 */
function createFrozenHandle<T extends object>(initial: T, copy: (source: T) => T): Handle<T> {
  let current = Object.freeze(initial);
  let frozen = current;

  return {
    checkpoint: () => {
      frozen = Object.freeze(current);
    },
    read: () => current,
    restore: () => {
      current = frozen;
    },
    write: () => (Object.isFrozen(current) ? (current = copy(current)) : current)
  };
}

function range(size: number): number[] {
  return Array.from({ length: size }, (_, index) => index);
}

const BASELINE = 'Object.freeze()';

// #region Map

type MapImplementation = Implementation<Map<number, number>, readonly (readonly [number, number])[]>;

const mapImplementations: readonly MapImplementation[] = [
  { create: initial => createFrozenHandle(new Map(initial), source => new Map(source)), name: BASELINE },
  { create: initial => createLastKnownGoodHandle(new UnorderedMap(initial)), name: 'UnorderedMap' },
  { create: initial => createLastKnownGoodHandle(new OrderedMap(initial)), name: 'OrderedMap' },
  { create: initial => createLastKnownGoodHandle(new StrictOrderedMap(initial)), name: 'StrictOrderedMap' }
];

function createMapInitial(size: number): [number, number][] {
  return range(size).map(value => [value, value]);
}

const mapScenarios: readonly Scenario<MapImplementation>[] = [
  {
    name: 'Map: create from N entries',
    setup: (implementation, size) => {
      const initial = createMapInitial(size);

      return { op: () => implementation.create(initial) };
    }
  },
  {
    name: 'Map: get()',
    setup: (implementation, size) => {
      const handle = implementation.create(createMapInitial(size));
      const key = size >> 1;

      handle.write().set(-1, -1);

      return { op: () => handle.read().get(key) };
    }
  },
  {
    name: 'Map: set 1 → checkpoint',
    setup: (implementation, size) => {
      const handle = implementation.create(createMapInitial(size));
      let value = 0;

      return {
        op: () => {
          handle.write().set(size >> 1, value++);
          handle.checkpoint();
        }
      };
    }
  },
  {
    name: 'Map: add 1 → checkpoint → delete 1 → checkpoint',
    setup: (implementation, size) => {
      const handle = implementation.create(createMapInitial(size));

      return {
        op: () => {
          handle.write().set(-1, -1);
          handle.checkpoint();
          handle.write().delete(-1);
          handle.checkpoint();
        }
      };
    }
  },
  {
    name: 'Map: delete 1 → restore',
    setup: (implementation, size) => {
      const handle = implementation.create(createMapInitial(size));

      return {
        op: () => {
          handle.write().delete(0);
          handle.restore();
        }
      };
    }
  },
  {
    name: 'Map: delete 1 → restore → iterate',
    setup: (implementation, size) => {
      const handle = implementation.create(createMapInitial(size));

      return {
        op: () => {
          let sum = 0;

          handle.write().delete(0);
          handle.restore();

          for (const [, value] of handle.read()) {
            sum += value;
          }

          return sum;
        }
      };
    }
  }
];

// #endregion

// #region Set

type SetImplementation = Implementation<Set<number>, readonly number[]>;

const setImplementations: readonly SetImplementation[] = [
  { create: initial => createFrozenHandle(new Set(initial), source => new Set(source)), name: BASELINE },
  { create: initial => createLastKnownGoodHandle(new UnorderedSet(initial)), name: 'UnorderedSet' },
  { create: initial => createLastKnownGoodHandle(new OrderedSet(initial)), name: 'OrderedSet' },
  { create: initial => createLastKnownGoodHandle(new StrictOrderedSet(initial)), name: 'StrictOrderedSet' }
];

const setScenarios: readonly Scenario<SetImplementation>[] = [
  {
    name: 'Set: create from N values',
    setup: (implementation, size) => {
      const initial = range(size);

      return { op: () => implementation.create(initial) };
    }
  },
  {
    name: 'Set: has()',
    setup: (implementation, size) => {
      const handle = implementation.create(range(size));
      const value = size >> 1;

      handle.write().add(-1);

      return { op: () => handle.read().has(value) };
    }
  },
  {
    name: 'Set: add 1 → checkpoint → delete 1 → checkpoint',
    setup: (implementation, size) => {
      const handle = implementation.create(range(size));

      return {
        op: () => {
          handle.write().add(-1);
          handle.checkpoint();
          handle.write().delete(-1);
          handle.checkpoint();
        }
      };
    }
  },
  {
    name: 'Set: delete 1 → restore',
    setup: (implementation, size) => {
      const handle = implementation.create(range(size));

      return {
        op: () => {
          handle.write().delete(0);
          handle.restore();
        }
      };
    }
  },
  {
    name: 'Set: delete 1 → restore → iterate',
    setup: (implementation, size) => {
      const handle = implementation.create(range(size));

      return {
        op: () => {
          let sum = 0;

          handle.write().delete(0);
          handle.restore();

          for (const value of handle.read()) {
            sum += value;
          }

          return sum;
        }
      };
    }
  }
];

// #endregion

// #region Array

type ArrayImplementation = Implementation<number[], readonly number[]>;

const arrayImplementations: readonly ArrayImplementation[] = [
  { create: initial => createFrozenHandle(initial.slice(), source => source.slice()), name: BASELINE },
  { create: initial => createLastKnownGoodHandle(LastKnownGoodArray.from(initial)), name: 'Array' }
];

const arrayScenarios: readonly Scenario<ArrayImplementation>[] = [
  {
    name: 'Array: create from N elements',
    setup: (implementation, size) => {
      const initial = range(size);

      return { op: () => implementation.create(initial) };
    }
  },
  {
    name: 'Array: read 1 element',
    setup: (implementation, size) => {
      const handle = implementation.create(range(size));
      const index = size >> 1;

      handle.write()[0] = -1;

      return { op: () => handle.read()[index] };
    }
  },
  {
    name: 'Array: set 1 → checkpoint',
    setup: (implementation, size) => {
      const handle = implementation.create(range(size));
      const index = size >> 1;
      let value = 0;

      return {
        op: () => {
          handle.write()[index] = value++;
          handle.checkpoint();
        }
      };
    }
  },
  {
    name: 'Array: push 1 → checkpoint → pop 1 → checkpoint',
    setup: (implementation, size) => {
      const handle = implementation.create(range(size));

      return {
        op: () => {
          handle.write().push(-1);
          handle.checkpoint();
          handle.write().pop();
          handle.checkpoint();
        }
      };
    }
  },
  {
    name: 'Array: set 1 → restore',
    setup: (implementation, size) => {
      const handle = implementation.create(range(size));
      const index = size >> 1;

      return {
        op: () => {
          handle.write()[index] = -1;
          handle.restore();
        }
      };
    }
  },
  {
    name: 'Array: iterate',
    setup: (implementation, size) => {
      const handle = implementation.create(range(size));

      handle.write()[0] = -1;

      return {
        op: () => {
          let sum = 0;

          for (const value of handle.read()) {
            sum += value;
          }

          return sum;
        }
      };
    }
  }
];

// #endregion

printHeader(
  `${BASELINE} is the baseline: checkpoint freezes the current object, first write after checkpoint copies it, restore swaps back to the frozen object.`
);

runScenarios(mapImplementations, mapScenarios);
runScenarios(setImplementations, setScenarios);
runScenarios(arrayImplementations, arrayScenarios);

runRetainedMemory(mapImplementations, (implementation, size, count) => {
  const initial = createMapInitial(size);

  return { 'Map: checkpointed': measureRetained(count, () => implementation.create(initial)) };
});

runRetainedMemory(setImplementations, (implementation, size, count) => {
  const initial = range(size);

  return { 'Set: checkpointed': measureRetained(count, () => implementation.create(initial)) };
});

runRetainedMemory(arrayImplementations, (implementation, size, count) => {
  const initial = range(size);

  return { 'Array: checkpointed': measureRetained(count, () => implementation.create(initial)) };
});
