import { createUndoable, type Undoable } from './createUndoable.ts';
import { createUndoableObject, type UndoableObject } from './createUndoableObject.ts';
import { measureRetained, printHeader, runRetainedMemory, runScenarios, type Scenario } from './helper.benchmark.ts';
import * as Symbol from './symbol.ts';

// Run with "npm run benchmark:object", environment variables:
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
    name: 'createUndoableObject',
    create: initial => createUndoableObject(initial) as Bag,
    commit: object => ((object as UndoableObject<Bag>)[Symbol.checkpoint](), object),
    rollback: object => ((object as UndoableObject<Bag>)[Symbol.restore](), object)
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

const scenarios: readonly Scenario<Implementation>[] = [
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
    name: 'Set all N properties → rollback',
    setup: (implementation, size) => {
      const keys = Object.keys(createInitial(size));
      let object = implementation.create(createInitial(size));
      let value = 0;

      return {
        op: () => {
          for (const key of keys) {
            object[key] = value++;
          }

          return (object = implementation.rollback(object));
        }
      };
    }
  },
  {
    name: 'Delete 1 → rollback',
    setup: (implementation, size) => {
      let object = implementation.create(createInitial(size));

      return {
        op: () => {
          delete object['k0'];

          return (object = implementation.rollback(object));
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
    name: 'Object.keys() (no pending change)',
    setup: (implementation, size) => {
      const object = implementation.create(createInitial(size));

      return { op: () => Object.keys(object) };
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
    name: 'Object.keys() (1 pending deletion)',
    setup: (implementation, size) => {
      const object = implementation.create(createInitial(size));

      delete object['k0'];

      return { op: () => Object.keys(object) };
    }
  },
  {
    name: 'JSON.stringify() (no pending change)',
    setup: (implementation, size) => {
      const object = implementation.create(createInitial(size));

      return { op: () => JSON.stringify(object) };
    }
  },
  {
    name: 'JSON.stringify() (N pending changes)',
    setup: (implementation, size) => {
      const object = implementation.create(createInitial(size));

      for (const key of Object.keys(object)) {
        object[key] = -1;
      }

      return { op: () => JSON.stringify(object) };
    }
  }
];

printHeader('Spread snapshot is the baseline: mutable object with a snapshot by shallow cloning ({ ...object }).');
runScenarios(implementations, scenarios);
runRetainedMemory(implementations, (implementation, size, count) => {
  const initial = createInitial(size);
  const keys = Object.keys(initial);
  const objects = Array.from({ length: count }, () => implementation.create(initial));
  let index = 0;

  return {
    committed: measureRetained(count, () => implementation.create(initial)),
    // Retained memory of N pending changes, excluding the object itself.
    'N pending changes': measureRetained(count, () => {
      const object = objects[index++] as Bag;

      for (const key of keys) {
        object[key] = -1;
      }

      return object;
    })
  };
});
