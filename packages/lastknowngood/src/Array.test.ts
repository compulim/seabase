import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { LastKnownGoodArray } from './Array.ts';
import { checkpoint, restore } from './checkpoint.ts';

const NodeTest = { afterEach, beforeEach, describe, it };

/** Seeded pseudo-random number generator (mulberry32), returns an integer in [0, max). */
function createRandom(seed: number): (max: number) => number {
  return max => {
    seed = (seed + 0x6d2b79f5) | 0;

    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);

    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;

    return Math.floor((((value ^ (value >>> 14)) >>> 0) / 4294967296) * max);
  };
}

/** Describes elements and holes of the array. */
function describeArray(array: readonly unknown[]): string {
  return JSON.stringify({ keys: Object.keys(array), length: array.length, values: Object.values(array) });
}

/** Runs random operations on the array and a native array side-by-side, returns mismatches. */
function fuzz(seed: number): string[] {
  const random = createRandom(seed);
  const array = new LastKnownGoodArray<number>(1, 2, 3);
  const mismatches: string[] = [];
  let native = [1, 2, 3];
  let snapshot = native.slice();

  // Each operation receives the same pre-generated random arguments for both arrays.
  const operations: readonly ((array: number[], a: number, b: number, c: number) => unknown)[] = [
    (array, a) => array.push(a),
    array => array.pop(),
    array => array.shift(),
    (array, a) => array.unshift(a),
    (array, a, b, c) => array.splice(b % 8, c % 3, a),
    array => array.reverse(),
    array => array.sort((x, y) => x - y),
    (array, a, b, c) => array.fill(a, b % 4, c % 8),
    (array, _, b, c) => array.copyWithin(b % 4, c % 4),
    (array, a, b) => (array[b % 12] = a),
    (array, _, b) => delete array[b % 8],
    (array, _, b) => (array.length = b % 10)
  ];

  for (let step = 0; step < 2_000; step++) {
    const operation = random(operations.length + 3);
    let label: string;

    if (operation < operations.length) {
      const run = operations[operation] as (array: number[], a: number, b: number, c: number) => unknown;
      const args = [random(100), random(100), random(100)] as const;
      const result = run(array, ...args);
      const nativeResult = run(native, ...args);

      label = `operation #${operation}(${args.join(', ')})`;

      JSON.stringify(result === array ? native : result) !== JSON.stringify(nativeResult) &&
        mismatches.push(`${step}: return value of ${label}`);
    } else if (operation < operations.length + 2) {
      label = 'checkpoint()';
      checkpoint(array);
      snapshot = native.slice();
    } else {
      label = 'restore()';
      restore(array);
      native = snapshot.slice();
    }

    describeArray(array) !== describeArray(native) &&
      mismatches.push(`${step}: after ${label}, got ${describeArray(array)}, expected ${describeArray(native)}`);
  }

  return mismatches;
}

scenario(
  'Array behaves as native array',
  bdd => {
    bdd
      .given('an array of 1, 2, 3', () => new LastKnownGoodArray(1, 2, 3))
      .when('it is read', () => {})
      .then('should be a genuine array', array => {
        assert.equal(Array.isArray(array), true);
        assert.ok(array instanceof Array);
        assert.ok(array instanceof LastKnownGoodArray);
        assert.equal(Object.prototype.toString.call(array), '[object Array]');
      })
      .and('should read elements', array => {
        assert.equal(array.length, 3);
        assert.equal(array[1], 2);
        assert.deepEqual([...array], [1, 2, 3]);
        assert.deepEqual(Object.keys(array), ['0', '1', '2']);
        assert.equal(JSON.stringify(array), '[1,2,3]');
      })
      .and('methods creating new arrays should return native arrays', array => {
        assert.equal(array.map(value => value * 2).constructor, Array);
        assert.equal(array.filter(Boolean).constructor, Array);
        assert.equal(array.slice().constructor, Array);
        assert.equal(array.concat([4]).constructor, Array);
      });

    bdd
      .given('nothing', () => {})
      .when('it is read', () => {})
      .then('constructor should have the same signature as Array', () => {
        assert.equal(new LastKnownGoodArray().length, 0);
        assert.equal(new LastKnownGoodArray(3).length, 3);
        assert.equal(0 in new LastKnownGoodArray(3), false);
        assert.deepEqual([...new LastKnownGoodArray('a')], ['a']);
        assert.deepEqual([...new LastKnownGoodArray(1, 2)], [1, 2]);
        assert.throws(() => new LastKnownGoodArray(-1), RangeError);
      });

    bdd
      .given('arrays created by from() and of()', () => ({
        fromArray: LastKnownGoodArray.from([1, 2]),
        mappedArray: LastKnownGoodArray.from([1, 2], value => value * 10),
        ofArray: LastKnownGoodArray.of(3, 4)
      }))
      .when('they are modified, then restore() is called', ({ fromArray, mappedArray, ofArray }) => {
        for (const array of [fromArray, mappedArray, ofArray]) {
          array.push(99);
          array[0] = 0;
          restore(array);
        }
      })
      .then('should restore to created elements', ({ fromArray, mappedArray, ofArray }) => {
        assert.ok(fromArray instanceof LastKnownGoodArray);
        assert.deepEqual([...fromArray], [1, 2]);
        assert.deepEqual([...mappedArray], [10, 20]);
        assert.deepEqual([...ofArray], [3, 4]);
      });

    bdd
      .given('a subclass', () => class SubArray<T> extends LastKnownGoodArray<T> {})
      .when('the subclass is constructed', SubArray => {
        try {
          new SubArray();
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should throw TypeError', (_, error) => assert.ok(error instanceof TypeError));

    bdd
      .given('a non-LastKnownGoodArray constructor', () => Array)
      .when('from() is called on it', Array => Reflect.apply(LastKnownGoodArray.from, Array, [[1, 2]]) as unknown)
      .then('should create native array', (_, array) => {
        assert.ok(!(array instanceof LastKnownGoodArray));
        assert.deepEqual(array, [1, 2]);
      });

    bdd
      .given('an array of 1, 2, 3', () => new LastKnownGoodArray(1, 2, 3))
      .when('restore() is called without checkpoint after changes', array => {
        array.push(4);
        array[0] = 0;
        restore(array);
      })
      .then('should restore to elements passed to the constructor', array => assert.deepEqual([...array], [1, 2, 3]));

    bdd
      .given('a large sparse array after checkpoint', () => {
        const array = new LastKnownGoodArray<number>();

        array[0] = 1;
        array[1_000_000] = 2;
        checkpoint(array);

        return array;
      })
      .when('it is truncated, then restore() is called', array => {
        array.length = 0;
        restore(array);
      })
      .then('should restore the elements and holes', array => {
        assert.equal(array.length, 1_000_001);
        assert.deepEqual(Object.keys(array), ['0', '1000000']);
      });

    bdd
      .given('a checkpointed array of 10,000 elements', () => {
        const array = LastKnownGoodArray.from({ length: 10_000 }, (_, index) => index);

        checkpoint(array);

        return array;
      })
      .and.oneOf([
        ['every element is kept', array => array],
        [
          'every 3rd element is kept, others are holes',
          array => {
            array.forEach((_, index) => index % 3 && delete array[index]);
            checkpoint(array);

            return array;
          }
        ]
      ])
      .when('it is truncated in steps with refills in between, then restore() is called', array => {
        const expected = { keys: Object.keys(array), values: [...array] };

        array.length = 9_000;
        array.length = 5_000;
        array[6_000] = -1;
        array[100] = -1;
        array.length = 4_000;
        array.length = 10;
        restore(array);

        return expected;
      })
      .then('should restore the elements and holes', (array, { keys, values }) => {
        assert.equal(array.length, 10_000);
        assert.deepEqual(Object.keys(array), keys);
        assert.deepEqual([...array], values);
      });

    bdd
      .given('an array of 1, 2, 3', () => new LastKnownGoodArray(1, 2, 3))
      .when('it is read', () => {})
      .then('setting non-index property should throw', array =>
        assert.throws(() => Object.assign(array, { value: 1 }), TypeError)
      )
      .and('defining accessor should throw', array =>
        assert.throws(() => Object.defineProperty(array, 0, { get: () => 1 }), TypeError)
      )
      .and('defining non-writable element should throw', array =>
        assert.throws(() => Object.defineProperty(array, 0, { value: 1, writable: false }), TypeError)
      )
      .and('Object.freeze() should throw', array => assert.throws(() => Object.freeze(array), TypeError))
      .and('Object.setPrototypeOf() should throw', array =>
        assert.throws(() => Object.setPrototypeOf(array, null), TypeError)
      )
      .and('making length non-writable should throw', array =>
        assert.throws(() => Object.defineProperty(array, 'length', { writable: false }), TypeError)
      );

    bdd
      .given('an array of 1, 2, 3', () => new LastKnownGoodArray(1, 2, 3))
      .when('elements are defined via Object.defineProperty() and length, then restore() is called', array => {
        Object.defineProperty(array, 1, { value: 20 });
        Object.defineProperty(array, 'length', { value: 1 });
        restore(array);
      })
      .then('should restore elements', array => assert.deepEqual([...array], [1, 2, 3]));

    bdd
      .given('an object inheriting from an array', () => {
        const array = new LastKnownGoodArray(1, 2, 3);

        return { array, child: Object.create(array) as number[] };
      })
      .when('an element is set on the child', ({ child }) => {
        child[0] = 10;
      })
      .then('should not modify the array', ({ array }) => assert.deepEqual([...array], [1, 2, 3]));

    bdd
      .given('an array of 1, 2', () => new LastKnownGoodArray(1, 2))
      .when.oneOf([
        ['2,000 random operations with seed 1', () => fuzz(1)],
        ['2,000 random operations with seed 2', () => fuzz(2)],
        ['2,000 random operations with seed 3', () => fuzz(3)]
      ])
      .then('should behave the same as native array', (_, mismatches) => assert.deepEqual(mismatches, []));
  },
  NodeTest
);
