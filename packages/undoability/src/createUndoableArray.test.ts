import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createUndoableArray } from './createUndoableArray.ts';
import * as Symbol from './symbol.ts';

const facility = { afterEach, beforeEach, describe, it };

/** Copies all own properties (including holes) in order. */
function cloneArray<T>(array: readonly T[]): T[] {
  const clone: T[] = [];

  for (const key of Reflect.ownKeys(array)) {
    key === 'length' || ((clone as unknown as Record<PropertyKey, unknown>)[key] = Reflect.get(array, key));
  }

  clone.length = array.length;

  return clone;
}

function expectSameAsArray(actual: readonly unknown[], expected: readonly unknown[]): void {
  expect(Array.isArray(actual)).toBe(true);
  expect(actual).toHaveLength(expected.length);
  expect(Reflect.ownKeys(actual)).toEqual(Reflect.ownKeys(expected));
  expect(Object.keys(actual)).toEqual(Object.keys(expected));
  expect([...actual]).toEqual([...expected]);

  for (const key of Reflect.ownKeys(expected)) {
    expect(Reflect.getOwnPropertyDescriptor(actual, key)).toEqual(Reflect.getOwnPropertyDescriptor(expected, key));
  }
}

scenario(
  'UndoableArray checkpoint/restore',
  bdd => {
    const changing = bdd
      .given('an array of 1, 2, 3', () => ({ array: createUndoableArray([1, 2, 3]) }))

      .when('elements are changed, pushed, and popped', ({ array }) => {
        array[0] = 10;
        array.push(4, 5);
        array.pop();
      })

      .then('should be an array', ({ array }) => {
        expect(Array.isArray(array)).toBe(true);
        expect(array).toBeInstanceOf(Array);
        expect(Object.prototype.toString.call(array)).toBe('[object Array]');
      })
      .and('should dirty read', ({ array }) => {
        expect(array[0]).toBe(10);
        expect(array).toHaveLength(4);
        expect([...array]).toEqual([10, 2, 3, 4]);
        expect(array.map(value => value * 2)).toEqual([20, 4, 6, 8]);
        expect(JSON.stringify(array)).toBe('[10,2,3,4]');
      });

    changing
      .when('checkpoint() is called', ({ array }) => array[Symbol.checkpoint]())

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should keep the changes', ({ array }) => expect([...array]).toEqual([10, 2, 3, 4]))

      .when('restore() is called after checkpoint', ({ array }) => array[Symbol.restore]())

      .then('should return false', (_, result) => expect(result).toBe(false))
      .and('should be no-op', ({ array }) => expect([...array]).toEqual([10, 2, 3, 4]))

      .when('further changes are made and restore() is called', ({ array }) => {
        array.shift();
        array.splice(1, 1, 7, 8, 9);
        array.sort();

        return array[Symbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should undo changes made since the last checkpoint', ({ array }) =>
        expectSameAsArray(array, [10, 2, 3, 4])
      );

    changing
      .when('restore() is called', ({ array }) => array[Symbol.restore]())

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should undo the changes', ({ array }) => expectSameAsArray(array, [1, 2, 3]))

      .when('checkpoint() is called after restore', ({ array }) => array[Symbol.checkpoint]())

      .then('should return false', (_, result) => expect(result).toBe(false));

    bdd
      .given('an array of 1, 2, 3', () => ({ array: createUndoableArray([1, 2, 3]) }))

      .when('an element is pushed and popped', ({ array }) => {
        array.push(4);
        array.pop();

        return [array[Symbol.checkpoint](), array[Symbol.restore]()];
      })

      .then('should have no changes', (_, result) => expect(result).toEqual([false, false]));
  },
  facility
);

scenario(
  'UndoableArray with holes',
  bdd => {
    bdd
      .given('a sparse array', () => {
        // eslint-disable-next-line no-sparse-arrays
        const initial = [1, , 3];

        return { array: createUndoableArray(initial), initial };
      })

      .when('it is read', () => {})

      .then('should keep holes', ({ array, initial }) => {
        expect(1 in array).toBe(false);
        expectSameAsArray(array, initial);
      })

      .when('holes are filled and elements are deleted, then restore() is called', ({ array }) => {
        array[1] = 2;
        delete array[0];

        return array[Symbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      // eslint-disable-next-line no-sparse-arrays
      .and('should restore the holes', ({ array }) => expectSameAsArray(array, [1, , 3]));

    bdd
      .given('an array of 0, 1, 2, 3', () => ({ array: createUndoableArray([0, 1, 2, 3]) }))

      .when('length is truncated and grown, then elements are set', ({ array }) => {
        array.length = 1;
        array.length = 4;
        array[3] = 30;
      })

      .then('should dirty read with holes', ({ array }) => {
        const expected = [0];

        expected[3] = 30;

        expectSameAsArray(array, expected);
      })

      .when('restore() is called', ({ array }) => array[Symbol.restore]())

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should restore truncated elements', ({ array }) => expectSameAsArray(array, [0, 1, 2, 3]));

    bdd
      .given('a sparse array with large length', () => {
        const initial: number[] = [];

        initial[0] = 0;
        initial[1_000_000] = 1;
        initial[2_000_000] = 2;

        return { array: createUndoableArray(initial), initial };
      })

      .when('length is set to 1 and restore() is called', ({ array }) => {
        array.length = 1;

        return array[Symbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should restore elements', ({ array, initial }) => {
        expect(Object.keys(array)).toEqual(['0', '1000000', '2000000']);
        expectSameAsArray(array, initial);
      });
  },
  facility
);

scenario(
  'UndoableArray with non-index properties',
  bdd => {
    bdd
      .given('an undoable array', () => ({ array: createUndoableArray([1, 2]) }))

      .when('it is read', () => {})

      .then('should throw on setting non-index property', ({ array }) =>
        expect(() => ((array as unknown as Record<string, unknown>)['value'] = 123)).toThrow(TypeError)
      )
      .and('should throw on setting non-canonical index', ({ array }) => {
        expect(() => ((array as unknown as Record<string, unknown>)['01'] = 123)).toThrow(TypeError);
        expect(() => ((array as unknown as Record<string, unknown>)['-1'] = 123)).toThrow(TypeError);
        expect(() => ((array as unknown as Record<string, unknown>)['4294967295'] = 123)).toThrow(TypeError);
      })
      .and('should throw on setting symbol property', ({ array }) =>
        expect(() => ((array as unknown as Record<symbol, unknown>)[globalThis.Symbol.iterator] = 123)).toThrow(
          TypeError
        )
      )
      .and('should throw on defining non-index property', ({ array }) =>
        expect(() => Object.defineProperty(array, 'value', { value: 123 })).toThrow(TypeError)
      )
      .and('should throw on Object.assign() with non-index property', ({ array }) =>
        expect(() => Object.assign(array, { value: 123 })).toThrow(TypeError)
      )
      .and('should throw on setting operations', ({ array }) =>
        expect(() => ((array as unknown as Record<symbol, unknown>)[Symbol.checkpoint] = () => true)).toThrow(TypeError)
      )
      .and('should allow deleting non-existent non-index property', ({ array }) =>
        expect(delete (array as unknown as Record<string, unknown>)['value']).toBe(true)
      )
      .and('should not be dirty after failed attempts', ({ array }) => {
        expect(array[Symbol.restore]()).toBe(false);
        expectSameAsArray(array, [1, 2]);
      });

    bdd
      .given('an array with non-index properties', () => Object.assign([1, 2], { value: 123 }))

      .when('an undoable array is created from it', initial => createUndoableArray(initial))

      .then('should only copy elements', (_, array) => expectSameAsArray(array, [1, 2]));
  },
  facility
);

scenario(
  'UndoableArray with unsupported operations',
  bdd => {
    bdd
      .given('an undoable array', () => ({ array: createUndoableArray([1, 2]) }))

      .when('unsupported operations are made', () => {})

      .then('should throw on Object.freeze()', ({ array }) => expect(() => Object.freeze(array)).toThrow(TypeError))
      .and('should throw on Object.setPrototypeOf()', ({ array }) =>
        expect(() => Object.setPrototypeOf(array, null)).toThrow(TypeError)
      )
      .and('should throw on defining accessor', ({ array }) =>
        expect(() => Object.defineProperty(array, 0, { get: () => 1 })).toThrow(TypeError)
      )
      .and('should throw on defining non-configurable property', ({ array }) =>
        expect(() => Object.defineProperty(array, 0, { configurable: false, value: 1 })).toThrow(TypeError)
      )
      .and('should throw on making length non-writable', ({ array }) =>
        expect(() => Object.defineProperty(array, 'length', { writable: false })).toThrow(TypeError)
      )
      .and('should throw on setting __proto__', ({ array }) =>
        expect(() => ((array as unknown as Record<string, unknown>)['__proto__'] = [])).toThrow(TypeError)
      )
      .and('should throw RangeError on invalid length', ({ array }) =>
        expect(() => (array.length = -1)).toThrow(RangeError)
      )
      .and('should save truncated elements when length is defined with changing valueOf()', ({ array }) => {
        let count = 0;

        Object.defineProperty(array, 'length', { value: { valueOf: () => (count++ ? 0 : 10) } });

        expect(array).toHaveLength(10);
        expect(array[Symbol.restore]()).toBe(true);
        expectSameAsArray(array, [1, 2]);
      })
      .and('should not truncate when length is set with changing valueOf() starting invalid', ({ array }) => {
        let count = 0;

        expect(
          () => ((array as unknown as Record<string, unknown>)['length'] = { valueOf: () => (count++ ? 0 : 1.5) })
        ).toThrow(RangeError);
        expectSameAsArray(array, [1, 2]);
      })
      .and('should throw when operations are called on another receiver', ({ array }) =>
        expect(() => array[Symbol.checkpoint].call([])).toThrow(TypeError)
      )
      .and('should not have operations as own properties', ({ array }) => {
        expect(Reflect.ownKeys(array)).toEqual(['0', '1', 'length']);
        expect(Symbol.checkpoint in array).toBe(true);
      })
      .and(
        'should define properties with default attributes as configurable, enumerable, and writable',
        ({ array }) => {
          Object.defineProperty(array, 2, { value: 3 });

          expect(Object.getOwnPropertyDescriptor(array, 2)).toEqual({
            configurable: true,
            enumerable: true,
            value: 3,
            writable: true
          });
          expect(array[Symbol.restore]()).toBe(true);
          expectSameAsArray(array, [1, 2]);
        }
      );
  },
  facility
);

scenario(
  'UndoableArray with edge cases',
  bdd => {
    bdd
      .given('a dense array of 10,000 elements', () => {
        const initial = Array.from({ length: 10_000 }, (_, index) => index);

        return { array: createUndoableArray(initial), initial };
      })

      .when('it is truncated by more than 1,024 elements repeatedly, then restore() is called', ({ array }) => {
        while (array.length > 1_100) {
          array.length -= 1_100;
          array.push(-1);
          array[0] = -1;
        }

        array.length = 0;

        return array[Symbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should restore all elements', ({ array, initial }) => expectSameAsArray(array, initial));

    bdd
      .given('a sparse array with Symbol.isConcatSpreadable', () => {
        // eslint-disable-next-line no-sparse-arrays
        const initial = [1, , 3] as number[];

        return { initial };
      })

      .when('created with Symbol.isConcatSpreadable of false and 0', ({ initial }) =>
        [false, 0].map(value => {
          const array = cloneArray(initial);

          (array as unknown as Record<symbol, unknown>)[globalThis.Symbol.isConcatSpreadable] = value;

          return createUndoableArray(array);
        })
      )

      .then('should copy elements and keep holes', ({ initial }, arrays) => {
        for (const array of arrays) {
          expectSameAsArray(array, initial);
        }
      });

    bdd
      .given('an array with a non-enumerable element and Symbol.isConcatSpreadable of false', () => {
        const initial: number[] = [];

        Object.defineProperty(initial, 0, { value: 42 });
        (initial as unknown as Record<symbol, unknown>)[globalThis.Symbol.isConcatSpreadable] = false;

        return { initial };
      })

      .when('an undoable array is created from it', ({ initial }) => createUndoableArray(initial))

      .then('should copy the non-enumerable element', (_, array) => expectSameAsArray(array, [42]));

    bdd
      .given('an inherited index setter on the prototype which writes to the array', () => {
        const array = createUndoableArray([1, 2]);
        const prototype = Object.getPrototypeOf(array);
        const parent = Object.getPrototypeOf(prototype);

        // The per-array prototype is frozen, so the setter is defined on `Array.prototype` and removed afterward.
        Object.defineProperty(parent, 5, {
          configurable: true,
          set(this: number[], value: number) {
            this[0] = value;
          }
        });

        return { array, parent };
      })

      .when('the setter is invoked and restore() is called', ({ array, parent }) => {
        try {
          array[5] = 10;

          expect(array[0]).toBe(10);

          return array[Symbol.restore]();
        } finally {
          delete parent[5];
        }
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should restore writes made by the setter', ({ array }) => expectSameAsArray(array, [1, 2]));
  },
  facility
);

scenario(
  'UndoableArray reads dirty changes like a mutable array',
  bdd => {
    bdd
      .given('an undoable array and a reference array', () => ({
        reference: [0, 1, 2, 3, 4] as number[],
        undoableArray: createUndoableArray<number>([0, 1, 2, 3, 4])
      }))

      .when('random changes, checkpoints and restores are made', ({ reference, undoableArray }) => {
        // Deterministic pseudo-random sequence (mulberry32), integer-safe with well-mixed output.
        let seed = 1;
        const random = (max: number) => {
          seed = (seed + 0x6d2b79f5) | 0;

          let value = Math.imul(seed ^ (seed >>> 15), seed | 1);

          value ^= value + Math.imul(value ^ (value >>> 7), value | 61);

          return ((value ^ (value >>> 14)) >>> 0) % max;
        };
        const operations = new Set<number>();
        let checkpointed = cloneArray(reference);
        let current = reference;

        const apply = (fn: (array: number[]) => unknown) => {
          fn(current);
          fn(undoableArray);
        };

        for (let step = 0; step < 5_000; step++) {
          const operation = random(24);

          operations.add(operation);
          const index = random(12);
          const value = random(100);

          if (operation < 4) {
            apply(array => (array[index] = value));
          } else if (operation < 5) {
            apply(array => delete array[index]);
          } else if (operation < 6) {
            apply(array => array.push(value));
          } else if (operation < 7) {
            apply(array => array.pop());
          } else if (operation < 8) {
            apply(array => array.shift());
          } else if (operation < 9) {
            apply(array => array.unshift(value));
          } else if (operation < 10) {
            // Sampled once, `apply()` calls the callback twice.
            const deleteCount = random(3);

            apply(array => array.splice(index >> 1, deleteCount, value, value + 1));
          } else if (operation < 11) {
            apply(array => array.sort((x, y) => x - y));
          } else if (operation < 12) {
            apply(array => array.reverse());
          } else if (operation < 13) {
            apply(array => (array.length = index));
          } else if (operation < 14) {
            apply(array => array.copyWithin(0, index >> 1));
          } else if (operation < 15) {
            apply(array => array.fill(value, index >> 1, index));
          } else if (operation < 16) {
            apply(array => ((array as unknown as Record<string, number>)[`${index}`] = value));
          } else if (operation < 17) {
            apply(array => (array.length = index + 5));
          } else if (operation < 18) {
            apply(array => Object.defineProperty(array, 'length', { value: index }));
          } else if (operation < 19) {
            apply(array =>
              Object.defineProperty(array, index, { configurable: true, enumerable: true, value, writable: true })
            );
          } else if (operation < 21) {
            undoableArray[Symbol.checkpoint]();
            checkpointed = cloneArray(current);
          } else {
            undoableArray[Symbol.restore]();
            current = cloneArray(checkpointed);
          }

          expectSameAsArray(undoableArray, current);
        }

        return { current, operations };
      })

      .then('should always read the same as the reference array', ({ undoableArray }, { current }) =>
        expectSameAsArray(undoableArray, current)
      )
      .and('should cover all operations', (_, { operations }) => expect(operations.size).toBe(24));
  },
  facility
);

// Loading another copy of the module, similar to loading 2 versions of the package.
const anotherCopy: typeof import('./createUndoableArray.ts') = await import(
  new URL('./createUndoableArray.ts?another-copy', import.meta.url).href
);

scenario(
  'UndoableArray with multiple copies of the module',
  bdd => {
    bdd
      .given('an array created by another copy of the module', () => ({ array: anotherCopy.createUndoableArray([1]) }))

      .when('checkpoint() is called', ({ array }) => {
        array.push(2);

        return array[Symbol.checkpoint]();
      })

      .then('another copy should be a different module instance', () =>
        expect(anotherCopy.createUndoableArray).not.toBe(createUndoableArray)
      )
      .and('should return true', (_, result) => expect(result).toBe(true))

      .when('restore() is called', ({ array }) => {
        array.shift();

        return array[Symbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should restore the changes', ({ array }) => expect([...array]).toEqual([1, 2]));
  },
  facility
);
