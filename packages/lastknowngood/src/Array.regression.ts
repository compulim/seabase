/// <reference types="node" />

// Regression tests: created in response to review comments or bugs found in self-review.

import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { LastKnownGoodArray } from './Array.ts';
import { hasChanges, isLocked, lock } from './checkpoint.ts';

const NodeTest = { afterEach, beforeEach, describe, it };

// Another copy of this package, e.g. 2 versions are installed. The query string makes it a separate module instance.
const { LastKnownGoodArray: OtherCopyArray } = (await import(
  new URL('./Array.ts?copy=other', import.meta.url).href
)) as typeof import('./Array.ts');

/** Calls the function and returns the error thrown, or `undefined` if it did not throw. */
function catchError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }

  return undefined;
}

scenario(
  'lock() during length coercion must not allow truncation',
  bdd => {
    bdd
      .given('an array with [1]', () => LastKnownGoodArray.of(1))
      .when('length is set to an object which locks the array during coercion', array =>
        catchError(() =>
          Reflect.set(array, 'length', {
            valueOf() {
              lock(array);

              return 0;
            }
          })
        )
      )
      .then('should throw', (_, error) => assert.ok(error instanceof TypeError))
      .and('should be locked', array => assert.equal(isLocked(array), true))
      .and('should have values [1]', array => assert.deepEqual([...array], [1]));
  },
  NodeTest
);

scenario(
  'length coercions with different results must throw RangeError like native arrays',
  bdd => {
    bdd
      .given('an array with [1, 2, 3] and a length which coerces to 0 first, then 1', () => {
        let calls = 0;

        return {
          array: LastKnownGoodArray.of(1, 2, 3),
          length: {
            valueOf() {
              return calls++ === 0 ? 0 : 1;
            }
          } as unknown as number
        };
      })
      .when.oneOf<unknown>([
        [
          'length is assigned',
          ({ array, length }) =>
            catchError(() => {
              array.length = length;
            })
        ],
        [
          'length is defined via Object.defineProperty()',
          ({ array, length }) => catchError(() => Object.defineProperty(array, 'length', { value: length }))
        ]
      ])
      .then('should throw RangeError', (_, error) => assert.ok(error instanceof RangeError))
      .and('should have values [1, 2, 3]', ({ array }) => assert.deepEqual([...array], [1, 2, 3]))
      .and('should have no changes', ({ array }) => assert.equal(hasChanges(array), false));
  },
  NodeTest
);

scenario(
  'changes reverted manually are still changes',
  bdd => {
    bdd
      .given('an empty array', () => new LastKnownGoodArray<number>())
      .when('push(1) then pop() is called', array => {
        array.push(1);
        array.pop();
      })
      .then('should have changes', array => assert.equal(hasChanges(array), true))
      .when('lock() is called', array => catchError(() => lock(array)))
      .then('should throw', (_, error) => assert.ok(error instanceof TypeError))
      .and('should not be locked', array => assert.equal(isLocked(array), false));
  },
  NodeTest
);

scenario(
  'from() must validate the mapper like Array.from()',
  bdd => {
    bdd
      .given('a mapper of null', () => null)
      .when('from([1], null) is called', mapper =>
        catchError(() => LastKnownGoodArray.from([1], mapper as unknown as (value: number, index: number) => number))
      )
      .then('should throw', (_, error) => assert.ok(error instanceof TypeError));
  },
  NodeTest
);

scenario(
  'from() must read Symbol.iterator once like Array.from()',
  bdd => {
    bdd
      .given('an iterable which throws on the second read of Symbol.iterator', () => {
        let reads = 0;

        return {
          get [Symbol.iterator]() {
            if (reads++) {
              throw new Error('Symbol.iterator must be read once.');
            }

            return function* () {
              yield 1;
              yield 2;
            };
          }
        } as Iterable<number>;
      })
      .when('from() is called', iterable => {
        let array: unknown[] | undefined;
        const error = catchError(() => (array = LastKnownGoodArray.from(iterable)));

        return { array, error };
      })
      .then('should not throw', (_, { error }) => assert.equal(error, undefined))
      .and('should have values [1, 2]', (_, { array }) => assert.deepEqual(array && [...array], [1, 2]));
  },
  NodeTest
);

scenario(
  'from() and of() called on an unrelated constructor must construct with the length like native',
  bdd => {
    bdd
      .given('an unrelated constructor which records its arguments', () => {
        const constructorArgs: unknown[][] = [];

        function Result(this: unknown, ...args: unknown[]) {
          constructorArgs.push(args);
        }

        return { constructorArgs, Result };
      })
      .when.oneOf([
        ['of(1, 2) is called on it', ({ Result }) => void Reflect.apply(LastKnownGoodArray.of, Result, [1, 2])],
        [
          'from() is called on it with an array-like of length 2',
          ({ Result }) => void Reflect.apply(LastKnownGoodArray.from, Result, [{ 0: 1, 1: 2, length: 2 }])
        ]
      ])
      .then('should construct once with 2', ({ constructorArgs }) => assert.deepEqual(constructorArgs, [[2]]));
  },
  NodeTest
);

scenario(
  'from() must not close the iterator when reading the yielded value throws like Array.from()',
  bdd => {
    bdd
      .given('an iterable whose result value getter throws and which counts return() calls', () => {
        const counter = { closed: 0 };

        const iterable: Iterable<number> = {
          [Symbol.iterator]: () => ({
            next: () =>
              ({
                done: false,
                get value(): number {
                  throw new Error('Cannot read value.');
                }
              }) as IteratorResult<number>,
            return() {
              counter.closed++;

              return { done: true, value: undefined };
            }
          })
        };

        return { counter, iterable };
      })
      .when('from() is called', ({ iterable }) => catchError(() => LastKnownGoodArray.from(iterable)))
      .then('should throw the error from the value getter', (_, error) =>
        assert.equal((error as Error | undefined)?.message, 'Cannot read value.')
      )
      .and('should not close the iterator', ({ counter }) => assert.equal(counter.closed, 0));
  },
  NodeTest
);

scenario(
  'subclassing must be denied',
  bdd => {
    bdd
      .given('a subclass', () => class SubArray extends LastKnownGoodArray<number> {})
      .when.oneOf<unknown>([
        ['the subclass is constructed', SubArray => catchError(() => new SubArray())],
        ['from() is called on the subclass', SubArray => catchError(() => SubArray.from([1, 2]))],
        ['of() is called on the subclass', SubArray => catchError(() => SubArray.of(1, 2))],
        [
          'the class is constructed with another new.target',
          SubArray => catchError(() => Reflect.construct(LastKnownGoodArray, [], SubArray))
        ]
      ])
      .then('should throw TypeError', (_, error) => assert.ok(error instanceof TypeError));
  },
  NodeTest
);

scenario(
  'from() and of() must define elements instead of invoking setters on the prototype',
  bdd => {
    bdd
      .given('a setter on index 0 of the prototype which captures this', () => ({
        escaped: [] as unknown[]
      }))
      .when.oneOf<{ array: unknown[]; escaped: unknown[] }>(
        (
          [
            ['from([7]) is called', () => LastKnownGoodArray.from([7])],
            ['from() is called with an array-like of 7', () => LastKnownGoodArray.from({ 0: 7, length: 1 })],
            ['of(7) is called', () => LastKnownGoodArray.of(7)]
          ] as const
        ).map(([name, create]) => [
          name,
          ({ escaped }) => {
            Object.defineProperty(LastKnownGoodArray.prototype, '0', {
              configurable: true,
              set(this: unknown) {
                escaped.push(this);
              }
            });

            try {
              return { array: create(), escaped };
            } finally {
              delete (LastKnownGoodArray.prototype as unknown as Record<string, unknown>)['0'];
            }
          }
        ])
      )
      .then('should have own element 7 at index 0', (_, { array }) => {
        assert.equal(Object.hasOwn(array, 0), true);
        assert.equal(array[0], 7);
      })
      .and('should not invoke the setter', (_, { escaped }) => assert.deepEqual(escaped, []));
  },
  NodeTest
);

scenario(
  'from() and of() called on LastKnownGoodArray of another package copy must checkpoint the elements',
  bdd => {
    bdd
      .given('LastKnownGoodArray of another package copy', () => OtherCopyArray)
      .when.oneOf<unknown[]>([
        ['from([1, 2]) is called on it', OtherCopy => Reflect.apply(LastKnownGoodArray.from, OtherCopy, [[1, 2]])],
        [
          'from() with a mapper is called on it',
          OtherCopy => Reflect.apply(LastKnownGoodArray.from, OtherCopy, [[0, 1], (value: number) => value + 1])
        ],
        ['of(1, 2) is called on it', OtherCopy => Reflect.apply(LastKnownGoodArray.of, OtherCopy, [1, 2])]
      ])
      .then('should be an instance of the other copy', (OtherCopy, array) => assert.ok(array instanceof OtherCopy))
      .and('should have values [1, 2]', (_, array) => assert.deepEqual([...array], [1, 2]))
      .and('should have no changes', (_, array) =>
        assert.equal(hasChanges(array as LastKnownGoodArray<number>), false)
      );
  },
  NodeTest
);
