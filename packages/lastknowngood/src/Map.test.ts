import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { checkpoint, restore } from './checkpoint.ts';
import { OrderedMap, StrictOrderedMap, UnorderedMap } from './Map.ts';

const NodeTest = { afterEach, beforeEach, describe, it };

/** Calls the function and returns the error thrown, or `undefined` if it did not throw. */
function catchError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }

  return undefined;
}

type Entry = [string, number];

const ABC: readonly Entry[] = [
  ['a', 1],
  ['b', 2],
  ['c', 3]
];

/** Seeded pseudo-random number generator (mulberry32), returns an integer in [0, max). */
function createRandom(seed: number): (max: number) => number {
  return max => {
    seed = (seed + 0x6d2b79f5) | 0;

    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);

    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;

    return Math.floor((((value ^ (value >>> 14)) >>> 0) / 4294967296) * max);
  };
}

function stringify(map: Map<number, number>): string {
  return JSON.stringify([...map]);
}

/** Runs random operations on the map and a native map side-by-side, returns mismatches. */
function fuzz(ordered: boolean, seed: number): string[] {
  const random = createRandom(seed);
  const initial: [number, number][] = [
    [0, 0],
    [1, 1],
    [2, 2]
  ];
  const map = ordered ? new OrderedMap(initial) : new UnorderedMap(initial);
  const mismatches: string[] = [];
  let native = new Map(initial);
  let snapshot = new Map(native);

  for (let step = 0; step < 2_000; step++) {
    const key = random(12);
    const value = random(3);
    const operation = random(100);
    let label: string;

    if (operation < 45) {
      label = `set(${key}, ${value})`;
      assert.equal(map.set(key, value), map);
      native.set(key, value);
    } else if (operation < 75) {
      label = `delete(${key})`;
      map.delete(key) !== native.delete(key) && mismatches.push(`${step}: return value of ${label}`);
    } else if (operation < 77) {
      label = 'clear()';
      map.clear();
      native.clear();
    } else if (operation < 88) {
      label = 'checkpoint()';
      checkpoint(map);
      snapshot = new Map(native);
    } else {
      label = 'restore()';
      restore(map);

      if (!ordered) {
        // Unordered: same entries, then continue with the order of the restored map.
        JSON.stringify([...map].sort()) !== JSON.stringify([...snapshot].sort()) &&
          mismatches.push(`${step}: entries after ${label}, got ${stringify(map)}, expected ${stringify(snapshot)}`);
        snapshot = new Map(map);
      }

      native = new Map(snapshot);
    }

    map.size !== native.size && mismatches.push(`${step}: size after ${label}`);
    map.get(key) !== native.get(key) && mismatches.push(`${step}: get(${key}) after ${label}`);
    stringify(map) !== stringify(native) &&
      mismatches.push(`${step}: iteration after ${label}, got ${stringify(map)}, expected ${stringify(native)}`);
  }

  return mismatches;
}

for (const [name, MapClass] of [
  ['OrderedMap', OrderedMap],
  ['UnorderedMap', UnorderedMap]
] as const) {
  scenario(
    `${name} behaves as native Map`,
    bdd => {
      bdd
        .given('a map of a, b, c', () => new MapClass(ABC))
        .when('it is read', () => {})
        .then('should be a genuine Map', map => {
          assert.ok(map instanceof Map);
          assert.ok(map instanceof UnorderedMap);
          assert.equal(Object.prototype.toString.call(map), '[object Map]');
        })
        .and('Map.prototype methods should read the entries', map => {
          assert.equal(Map.prototype.get.call(map, 'b'), 2);
          assert.deepEqual(Array.from(Map.prototype.keys.call(map)), ['a', 'b', 'c']);
          assert.equal(Reflect.get(Map.prototype, 'size', map), 3);
        })
        .and('should iterate via all iterators', map => {
          assert.deepEqual([...map], ABC);
          assert.deepEqual([...map.entries()], ABC);
          assert.deepEqual([...map.keys()], ['a', 'b', 'c']);
          assert.deepEqual([...map.values()], [1, 2, 3]);
        })
        .and('forEach() should pass value, key, map, and thisArg', map => {
          const calls: unknown[] = [];
          const thisArg = {};

          map.forEach(function (this: unknown, value, key, target) {
            calls.push([value, key, target === map, this === thisArg]);
          }, thisArg);

          assert.deepEqual(calls, [
            [1, 'a', true, true],
            [2, 'b', true, true],
            [3, 'c', true, true]
          ]);
        });

      bdd
        .given('a map of a, b, c', () => new MapClass(ABC))
        .when('a is updated to the same value, then b is updated and set back', map => {
          map.set('a', 1);
          map.set('b', 20);
          map.set('b', 2);
          restore(map);
        })
        .then('should keep the entries and order', map => assert.deepEqual([...map], ABC));

      bdd
        .given('a map of a, b, c', () => new MapClass(ABC))
        .when('restore() is called without checkpoint after changes', map => {
          map.set('d', 4);
          map.set('a', 10);
          map.delete('b');
          restore(map);
        })
        .then('should restore to entries passed to the constructor', map =>
          // UnorderedMap ignores order, [a, c, b] is good.
          assert.deepEqual(
            [...map],
            MapClass === OrderedMap
              ? ABC
              : [
                  ['a', 1],
                  ['c', 3],
                  ['b', 2]
                ]
          )
        );

      bdd
        .given('a map of a, b, c', () => new MapClass(ABC))
        .when('clear() is called, then restore()', map => {
          map.clear();
          map.set('z', 26);
          restore(map);
        })
        .then('should restore all entries', map => assert.deepEqual([...map], ABC));

      bdd
        .given('a map with undefined value', () => new MapClass<string, undefined | number>([['a', undefined]]))
        .when('the value is updated, then restore() is called', map => {
          map.set('a', 1);
          restore(map);
        })
        .then('should have the key with undefined value', map => {
          assert.equal(map.has('a'), true);
          assert.strictEqual(map.get('a'), undefined);
        });

      bdd
        .given('a map with key -0', () => new MapClass([[-0, 'zero']]))
        .when('key 0 is deleted, then restore() is called', map => {
          map.delete(0);
          restore(map);
        })
        .then('should have key +0', map => assert.equal(Object.is([...map.keys()][0], 0), true));

      bdd
        .given('nothing', () => {})
        .when('it is read', () => {})
        .then('constructor should throw on non-entry as native', () => {
          assert.throws(() => new Map([1] as unknown as Entry[]), TypeError);
          assert.throws(() => new MapClass([1] as unknown as Entry[]), TypeError);
        })
        .and('constructor should accept null and undefined', () => {
          assert.equal(new MapClass(null).size, 0);
          assert.equal(new MapClass(undefined).size, 0);
        })
        .and('getOrInsert() should only exist if supported by the platform', () =>
          assert.equal('getOrInsert' in MapClass.prototype, 'getOrInsert' in Map.prototype)
        );

      bdd
        .given('a map of a, b, c', () => new MapClass(ABC))
        .when.oneOf([
          ['2,000 random operations with seed 1', () => fuzz(MapClass === OrderedMap, 1)],
          ['2,000 random operations with seed 2', () => fuzz(MapClass === OrderedMap, 2)],
          ['2,000 random operations with seed 3', () => fuzz(MapClass === OrderedMap, 3)]
        ])
        .then('should behave the same as native Map', (_, mismatches) => assert.deepEqual(mismatches, []));
    },
    NodeTest
  );
}

scenario(
  'OrderedMap keeps iteration order',
  bdd => {
    bdd
      .given('an ordered map of a, b, c after checkpoint', () => {
        const map = new OrderedMap(ABC);

        checkpoint(map);

        return map;
      })
      .when('a is deleted and re-set, d is set, b is updated, then restore() is called', map => {
        map.delete('a');
        map.set('a', 10);
        map.set('d', 4);
        map.set('b', 20);
        restore(map);
      })
      .then('should iterate in checkpointed order', map => {
        assert.deepEqual([...map], ABC);
        assert.deepEqual([...map.keys()], ['a', 'b', 'c']);
        assert.deepEqual([...map.values()], [1, 2, 3]);
        assert.deepEqual([...map.entries()], ABC);
      });
  },
  NodeTest
);

scenario(
  'UnorderedMap does not keep iteration order on restore',
  bdd => {
    bdd
      .given('an unordered map of a, b, c', () => new UnorderedMap(ABC))
      .when('a is deleted, then restore() is called', map => {
        map.delete('a');
        restore(map);
      })
      .then('should restore a to the end', map =>
        // We ignore order, [b, c, a] is good.
        assert.deepEqual(
          [...map],
          [
            ['b', 2],
            ['c', 3],
            ['a', 1]
          ]
        )
      )
      .and('should not be an OrderedMap', map => assert.ok(!(map instanceof OrderedMap)))
      .when('d is added', map => map.set('d', 4))
      .then('should append d', map =>
        // We ignore order, [b, c, a, d] is good.
        assert.deepEqual(
          [...map],
          [
            ['b', 2],
            ['c', 3],
            ['a', 1],
            ['d', 4]
          ]
        )
      );
  },
  NodeTest
);

scenario(
  'subclassing must be denied',
  bdd => {
    bdd
      .given('nothing', () => undefined)
      .when.oneOf<unknown>([
        [
          'a subclass of UnorderedMap is constructed',
          () => catchError(() => new (class extends UnorderedMap<number, number> {})())
        ],
        [
          'a subclass of OrderedMap is constructed',
          () => catchError(() => new (class extends OrderedMap<number, number> {})())
        ],
        [
          'a subclass of StrictOrderedMap is constructed',
          () => catchError(() => new (class extends StrictOrderedMap<number, number> {})())
        ],
        [
          'UnorderedMap is constructed with another new.target',
          () => catchError(() => Reflect.construct(UnorderedMap, [], class {}))
        ]
      ])
      .then('should throw TypeError', (_, error) => assert.ok(error instanceof TypeError));

    bdd
      .given('nothing', () => undefined)
      .when.oneOf<unknown>([
        ['UnorderedMap is constructed', () => new UnorderedMap()],
        ['OrderedMap is constructed', () => new OrderedMap()],
        ['StrictOrderedMap is constructed', () => new StrictOrderedMap()]
      ])
      .then('should construct', (_, map) => assert.ok(map instanceof Map));
  },
  NodeTest
);
