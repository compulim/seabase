import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { UndoableMap, UndoableUnorderedMap } from './UndoableMap.ts';
import * as Symbol from './symbol.ts';

const facility = { afterEach, beforeEach, describe, it };

type Entry = [string, number];

const ABC: readonly Entry[] = [
  ['a', 1],
  ['b', 2],
  ['c', 3]
];

scenario(
  'UndoableMap checkpoint/restore',
  bdd => {
    const changing = bdd
      .given('a map of a, b, c', () => ({ map: new UndoableMap(ABC) }))

      .when('entries are set, updated, and deleted', ({ map }) => {
        map.set('d', 4);
        map.set('a', 10);
        map.delete('b');
      })

      .then('should be a Map', ({ map }) => {
        expect(map).toBeInstanceOf(Map);
        expect(Object.prototype.toString.call(map)).toBe('[object Map]');
      })
      .and('should dirty read', ({ map }) => {
        expect(map.has('b')).toBe(false);
        expect(map.get('a')).toBe(10);
        expect(map.get('d')).toBe(4);
        expect(map.size).toBe(3);
        expect(Array.from(map)).toEqual([
          ['a', 10],
          ['c', 3],
          ['d', 4]
        ]);
      })
      .and('Map.prototype methods should dirty read', ({ map }) => {
        expect(Map.prototype.get.call(map, 'a')).toBe(10);
        expect(Array.from(Map.prototype.keys.call(map))).toEqual(['a', 'c', 'd']);
      });

    changing
      .when('checkpoint() is called', ({ map }) => map[Symbol.checkpoint]())

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should keep the changes', ({ map }) =>
        expect(Array.from(map)).toEqual([
          ['a', 10],
          ['c', 3],
          ['d', 4]
        ])
      )

      .when('restore() is called after checkpoint', ({ map }) => map[Symbol.restore]())

      .then('should return false', (_, result) => expect(result).toBe(false))

      .when('further changes are made and restore() is called', ({ map }) => {
        map.set('e', 5);
        map.set('c', 30);
        map.delete('a');

        return map[Symbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should undo changes made since the last checkpoint', ({ map }) =>
        expect(Array.from(map)).toEqual([
          ['a', 10],
          ['c', 3],
          ['d', 4]
        ])
      );

    changing
      .when('restore() is called', ({ map }) => map[Symbol.restore]())

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should undo the changes', ({ map }) => {
        expect(Array.from(map)).toEqual(ABC);
        expect(map.size).toBe(3);
      })

      .when('checkpoint() is called after restore', ({ map }) => map[Symbol.checkpoint]())

      .then('should return false', (_, result) => expect(result).toBe(false));

    bdd
      .given('a map of a, b, c', () => ({ map: new UndoableMap(ABC) }))

      .when('only values are updated and restore() is called', ({ map }) => {
        map.set('b', 20);
        map.set('a', 10);

        return map[Symbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should restore values in-place', ({ map }) => expect(Array.from(map)).toEqual(ABC));

    bdd
      .given('a map of a, b, c', () => ({ map: new UndoableMap(ABC) }))

      .when('existing entries are set with the same value and missing keys are deleted', ({ map }) => [
        map.set('a', 1),
        map.delete('z'),
        map[Symbol.checkpoint](),
        map[Symbol.restore]()
      ])

      .then('set() should return the map', ({ map }, [result]) => expect(result).toBe(map))
      .and('delete() should return false', (_, [, result]) => expect(result).toBe(false))
      .and('should have no changes', (_, [, , checkpointResult, restoreResult]) => {
        expect(checkpointResult).toBe(false);
        expect(restoreResult).toBe(false);
      });

    bdd
      .given('a map of a, b, c', () => ({ map: new UndoableMap(ABC) }))

      .when('a value is updated then set back', ({ map }) => {
        map.set('a', 10);
        map.set('a', 1);

        return [map[Symbol.checkpoint](), map[Symbol.restore]()];
      })

      .then('should have no changes', (_, results) => expect(results).toEqual([false, false]));

    bdd
      .given('an empty undoable map', () => ({ map: new UndoableMap<string, number>() }))

      .when('an entry is set then deleted', ({ map }) => {
        map.set('a', 1);
        map.delete('a');

        return [map[Symbol.checkpoint](), map[Symbol.restore]()];
      })

      .then('should have no changes', (_, results) => expect(results).toEqual([false, false]));
  },
  facility
);

scenario(
  'UndoableMap ordering',
  bdd => {
    bdd
      .given('a map of a, b, c', () => ({ map: new UndoableMap(ABC) }))

      .when('a checkpointed key is deleted and re-set', ({ map }) => {
        map.delete('a');
        map.set('a', 10);
      })

      .then('should enumerate the key last', ({ map }) => expect(Array.from(map.keys())).toEqual(['b', 'c', 'a']))

      .when('checkpoint() is called', ({ map }) => map[Symbol.checkpoint]())

      .then('should keep the order', ({ map }) =>
        expect(Array.from(map)).toEqual([
          ['b', 2],
          ['c', 3],
          ['a', 10]
        ])
      )

      .when('more changes are made and restore() is called', ({ map }) => {
        map.delete('b');
        map.set('d', 4);
        map.set('b', 20);
        map.set('c', 30);

        return map[Symbol.restore]();
      })

      .then('should restore the checkpointed order', ({ map }) =>
        expect(Array.from(map)).toEqual([
          ['b', 2],
          ['c', 3],
          ['a', 10]
        ])
      );

    bdd
      .given('a map of a, b, c', () => ({ map: new UndoableMap(ABC) }))

      .when('entries are mixed set, updated, deleted, and re-set then checkpointed', ({ map }) => {
        map.set('d', 4);
        map.set('a', 10);
        map.delete('b');
        map.set('e', 5);
        map.set('b', 20);
        map.delete('d');
        map.set('d', 40);
        map.set('b', 200);

        const dirty = Array.from(map);

        map[Symbol.checkpoint]();

        return dirty;
      })

      .then('should enumerate the same order as dirty read', ({ map }, dirty) => {
        expect(dirty).toEqual([
          ['a', 10],
          ['c', 3],
          ['e', 5],
          ['b', 200],
          ['d', 40]
        ]);
        expect(Array.from(map)).toEqual(dirty);
      })
      .and('restore() after checkpoint should keep the order', ({ map }) => {
        map.set('f', 6);
        map.set('a', 100);
        map[Symbol.restore]();

        expect(Array.from(map)).toEqual([
          ['a', 10],
          ['c', 3],
          ['e', 5],
          ['b', 200],
          ['d', 40]
        ]);
      });
  },
  facility
);

scenario(
  'UndoableMap clear()',
  bdd => {
    bdd
      .given('a map of a, b, c with dirty entry d', () => {
        const map = new UndoableMap(ABC);

        map.set('d', 4);

        return { map };
      })

      .when('clear() is called', ({ map }) => map.clear())

      .then('should return undefined', (_, result) => expect(result).toBeUndefined())
      .and('should be empty', ({ map }) => {
        expect(map.size).toBe(0);
        expect(map.has('a')).toBe(false);
        expect(map.has('d')).toBe(false);
      })

      .when('restore() is called', ({ map }) => map[Symbol.restore]())

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should restore the checkpointed entries', ({ map }) => expect(Array.from(map)).toEqual(ABC))

      .when('clear(), set() and checkpoint() are called', ({ map }) => {
        map.clear();
        map.set('b', 20);

        return map[Symbol.checkpoint]();
      })

      .then('should keep only the new entry', ({ map }) => expect(Array.from(map)).toEqual([['b', 20]]));
  },
  facility
);

scenario(
  'UndoableMap with Map members',
  bdd => {
    bdd
      .given('a map of a, b, c with changes', () => {
        const map = new UndoableMap(ABC);

        map.set('d', 4);
        map.delete('a');

        return { map };
      })

      .when('iterating with forEach(), entries(), keys(), and values()', ({ map }) => {
        const forEachEntries: unknown[] = [];

        map.forEach((value, key, self) => forEachEntries.push([key, value, self === map]));

        return {
          entries: Array.from(map.entries()),
          forEach: forEachEntries,
          keys: Array.from(map.keys()),
          values: Array.from(map.values())
        };
      })

      .then('should iterate dirty entries', (_, result) =>
        expect(result).toEqual({
          entries: [
            ['b', 2],
            ['c', 3],
            ['d', 4]
          ],
          forEach: [
            ['b', 2, true],
            ['c', 3, true],
            ['d', 4, true]
          ],
          keys: ['b', 'c', 'd'],
          values: [2, 3, 4]
        })
      )

      .when('copied into a new Map', ({ map }) => new Map(map))

      .then('should copy dirty entries', (_, result) =>
        expect(Array.from(result)).toEqual([
          ['b', 2],
          ['c', 3],
          ['d', 4]
        ])
      );

    bdd
      .given('a map of NaN and 0', () => ({
        map: new UndoableMap<number, string>([
          [NaN, 'nan'],
          [0, 'zero']
        ])
      }))

      .when('NaN and -0 are deleted and restored', ({ map }) => {
        const deleted = [map.delete(NaN), map.delete(-0)];

        return { deleted, restored: map[Symbol.restore]() };
      })

      .then('should use SameValueZero', ({ map }, { deleted, restored }) => {
        expect(deleted).toEqual([true, true]);
        expect(restored).toBe(true);
        expect(Array.from(map)).toEqual([
          [NaN, 'nan'],
          [0, 'zero']
        ]);
      });

    bdd
      .given('a map with a NaN value', () => ({ map: new UndoableMap([['a', NaN]]) }))

      .when('the same NaN value is set', ({ map }) => {
        map.set('a', NaN);

        return map[Symbol.checkpoint]();
      })

      .then('should have no changes', (_, result) => expect(result).toBe(false));

    bdd
      .given('a map with object keys', () => {
        const key1 = {};
        const key2 = {};

        return {
          key1,
          key2,
          map: new UndoableMap<object, number>([
            [key1, 1],
            [key2, 2]
          ])
        };
      })

      .when('an object key is updated and restored', ({ key1, map }) => {
        map.set(key1, 10);

        return map[Symbol.restore]();
      })

      .then('should restore the value of the object key', ({ key1, key2, map }) => {
        expect(map.get(key1)).toBe(1);
        expect(map.get(key2)).toBe(2);
      });
  },
  facility
);

const hasGetOrInsert = Object.prototype.hasOwnProperty.call(Map.prototype, 'getOrInsert');
const hasGetOrInsertComputed = Object.prototype.hasOwnProperty.call(Map.prototype, 'getOrInsertComputed');

scenario(
  'UndoableMap with getOrInsert() and getOrInsertComputed()',
  bdd => {
    bdd
      .given('a map of a, b, c', () => ({ map: new UndoableMap(ABC) }))

      .when('inspected', () => {})

      .then('should have getOrInsert() only if the platform supports it', ({ map }) =>
        expect('getOrInsert' in map).toBe(hasGetOrInsert)
      )
      .and('should have getOrInsertComputed() only if the platform supports it', ({ map }) =>
        expect('getOrInsertComputed' in map).toBe(hasGetOrInsertComputed)
      );

    if (hasGetOrInsert) {
      bdd
        .given('a map of a, b, c', () => ({ map: new UndoableMap(ABC) }))

        .when('getOrInsert() is called on existing and missing keys', ({ map }) => [
          map.getOrInsert('a', 10),
          map.getOrInsert('d', 4)
        ])

        .then('should return existing or inserted values', (_, result) => expect(result).toEqual([1, 4]))
        .and('should dirty read', ({ map }) => expect(Array.from(map.keys())).toEqual(['a', 'b', 'c', 'd']))

        .when('restore() is called', ({ map }) => map[Symbol.restore]())

        .then('should return true', (_, result) => expect(result).toBe(true))
        .and('should undo the insertion', ({ map }) => expect(Array.from(map)).toEqual(ABC));
    }

    if (hasGetOrInsertComputed) {
      bdd
        .given('a map of a, b, c', () => ({ map: new UndoableMap(ABC) }))

        .when('getOrInsertComputed() is called on a missing key', ({ map }) =>
          map.getOrInsertComputed('d', key => key.length * 4)
        )

        .then('should return the computed value', (_, result) => expect(result).toBe(4))

        .when('restore() is called', ({ map }) => map[Symbol.restore]())

        .then('should undo the insertion', ({ map }) => expect(Array.from(map)).toEqual(ABC))

        .when(
          'getOrInsertComputed() is called with a non-callable',
          ({ map }) =>
            () =>
              map.getOrInsertComputed('d', 1 as unknown as () => number)
        )

        .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError));
    }
  },
  facility
);

scenario(
  'UndoableMap with properties',
  bdd => {
    bdd
      .given('an undoable map with entries', () => ({ map: new UndoableMap(ABC) }))

      .when('inspected', () => {})

      .then('should have no own properties', ({ map }) => expect(Reflect.ownKeys(map)).toEqual([]))
      .and('should not be extensible', ({ map }) => expect(Object.isExtensible(map)).toBe(false))
      .and('should have operations as non-own properties', ({ map }) => {
        expect(Symbol.checkpoint in map).toBe(true);
        expect(Symbol.restore in map).toBe(true);
        expect(Object.prototype.hasOwnProperty.call(map, Symbol.checkpoint)).toBe(false);
      })
      .and('should have no enumerable properties', ({ map }) => {
        const keys: string[] = [];

        for (const key in map) {
          keys.push(key);
        }

        expect(keys).toEqual([]);
      })
      .and('should be an instance of Map and UndoableUnorderedMap', ({ map }) => {
        expect(map).toBeInstanceOf(Map);
        expect(map).toBeInstanceOf(UndoableUnorderedMap);
        expect(map).toBeInstanceOf(UndoableMap);
      })
      .and('should only override mutating members on the prototype', ({ map }) => {
        const prototype = Object.getPrototypeOf(map);

        expect(prototype).toBe(UndoableMap.prototype);
        expect(Reflect.ownKeys(prototype)).toEqual(['constructor']);
        expect(Object.getPrototypeOf(prototype)).toBe(UndoableUnorderedMap.prototype);
        expect(Object.getPrototypeOf(UndoableUnorderedMap.prototype)).toBe(Map.prototype);
        expect(Reflect.ownKeys(UndoableUnorderedMap.prototype)).toEqual(
          expect.arrayContaining(['clear', 'delete', 'set', Symbol.checkpoint, Symbol.restore])
        );
        expect(Reflect.ownKeys(UndoableUnorderedMap.prototype)).not.toEqual(expect.arrayContaining(['get']));
      })
      .and('should have frozen prototypes', () => {
        expect(Object.isFrozen(UndoableMap.prototype)).toBe(true);
        expect(Object.isFrozen(UndoableUnorderedMap.prototype)).toBe(true);
      })

      .when('a property is assigned', ({ map }) => () => {
        (map as unknown as Record<string, unknown>)['name'] = 'John';
      })

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))

      .when(
        'a property is defined',
        ({ map }) =>
          () =>
            Object.defineProperty(map, 'name', { value: 'John' })
      )

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))

      .when('set() is overwritten', ({ map }) => () => {
        (map as unknown as Record<string, unknown>)['set'] = () => {};
      })

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))

      .when('the prototype is overwritten', ({ map }) => () => {
        (Object.getPrototypeOf(map) as Record<string, unknown>)['set'] = () => {};
      })

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))

      .when(
        'the prototype is changed',
        ({ map }) =>
          () =>
            Object.setPrototypeOf(map, Map.prototype)
      )

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError));

    bdd
      .given('two undoable maps', () => ({
        map1: new UndoableMap([['a', 1]]),
        map2: new UndoableMap([['b', 2]])
      }))

      .when('set() of one map is called on another map', ({ map1, map2 }) => map1.set.call(map2, 'c', 3))

      .then('should return the receiver, same as native Map', ({ map2 }, result) => expect(result).toBe(map2))
      .and('should set on the receiver', ({ map1, map2 }) => {
        expect(Array.from(map1)).toEqual([['a', 1]]);
        expect(Array.from(map2)).toEqual([
          ['b', 2],
          ['c', 3]
        ]);
      })
      .and('should track the change of the receiver', ({ map2 }) => {
        expect(map2[Symbol.restore]()).toBe(true);
        expect(Array.from(map2)).toEqual([['b', 2]]);
      });

    bdd
      .given('an undoable map and a native Map', () => ({
        map: new UndoableMap([['a', 1]]),
        nativeMap: new Map([['b', 2]])
      }))

      .when(
        'set() of the undoable map is called on a native Map',
        ({ map, nativeMap }) =>
          () =>
            map.set.call(nativeMap, 'c', 3)
      )

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))
      .and('should not modify the native Map', ({ nativeMap }) => expect(Array.from(nativeMap)).toEqual([['b', 2]]))

      .when(
        'checkpoint() of the undoable map is called on a native Map',
        ({ map, nativeMap }) =>
          () =>
            map[Symbol.checkpoint].call(nativeMap)
      )

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError));
  },
  facility
);

/** Asserts all read members of the undoable map behave the same as the reference `Map`, including iteration order. */
function expectSameAsMap(undoableMap: Map<number, number>, reference: Map<number, number>): void {
  for (let key = -1; key <= 10; key++) {
    expect(undoableMap.has(key)).toBe(reference.has(key));
    expect(undoableMap.get(key)).toBe(reference.get(key));
  }

  expect(undoableMap.size).toBe(reference.size);
  expect([...undoableMap]).toEqual([...reference]);
  expect(Array.from(undoableMap[globalThis.Symbol.iterator]())).toEqual(Array.from(reference.entries()));
  expect(Array.from(undoableMap.entries())).toEqual(Array.from(reference.entries()));
  expect(Array.from(undoableMap.keys())).toEqual(Array.from(reference.keys()));
  expect(Array.from(undoableMap.values())).toEqual(Array.from(reference.values()));

  const forEachCalls: unknown[][] = [];

  undoableMap.forEach((value, key, map) => forEachCalls.push([key, value, map === undoableMap]));

  expect(forEachCalls).toEqual([...reference].map(([key, value]) => [key, value, true]));

  // Copies.
  expect([...new Map(undoableMap)]).toEqual([...reference]);
  expect(Object.fromEntries(undoableMap)).toEqual(Object.fromEntries(reference));
}

scenario(
  'UndoableMap reads dirty changes like a mutable Map',
  bdd => {
    bdd
      .given('an undoable map and a reference Map of 1, 2, 3', () => ({
        reference: new Map([
          [1, 10],
          [2, 20],
          [3, 30]
        ]),
        undoableMap: new UndoableMap([
          [1, 10],
          [2, 20],
          [3, 30]
        ])
      }))

      .when('a new key is set', ({ reference, undoableMap }) => {
        reference.set(4, 40);
        undoableMap.set(4, 40);
      })

      .then('should read the same as the reference Map', ({ reference, undoableMap }) => {
        expect([...undoableMap.keys()]).toEqual([1, 2, 3, 4]);
        expectSameAsMap(undoableMap, reference);
      })

      .when('the value of the first key is updated', ({ reference, undoableMap }) => {
        reference.set(1, 11);
        undoableMap.set(1, 11);
      })

      .then('should keep the position of the updated key', ({ reference, undoableMap }) => {
        expect([...undoableMap.entries()]).toEqual([
          [1, 11],
          [2, 20],
          [3, 30],
          [4, 40]
        ]);
        expectSameAsMap(undoableMap, reference);
      })

      .when('a checkpointed key is deleted and re-set', ({ reference, undoableMap }) => {
        for (const map of [reference, undoableMap]) {
          map.delete(2);
          map.set(2, 22);
        }
      })

      .then('should enumerate the re-set key last', ({ reference, undoableMap }) => {
        expect([...undoableMap.keys()]).toEqual([1, 3, 4, 2]);
        expect([...undoableMap.values()]).toEqual([11, 30, 40, 22]);
        expectSameAsMap(undoableMap, reference);
      })

      .when('the re-set key is updated again', ({ reference, undoableMap }) => {
        reference.set(2, 222);
        undoableMap.set(2, 222);
      })

      .then('should keep the re-set key last', ({ reference, undoableMap }) => {
        expect([...undoableMap.keys()]).toEqual([1, 3, 4, 2]);
        expectSameAsMap(undoableMap, reference);
      })

      .when('checkpoint() is called', ({ undoableMap }) => undoableMap[Symbol.checkpoint]())

      .then('should keep the dirty order', ({ reference, undoableMap }) => {
        expect([...undoableMap.entries()]).toEqual([
          [1, 11],
          [3, 30],
          [4, 40],
          [2, 222]
        ]);
        expectSameAsMap(undoableMap, reference);
      })

      .when('more changes are made', ({ reference, undoableMap }) => {
        for (const map of [reference, undoableMap]) {
          map.set(3, 33);
          map.delete(4);
          map.set(5, 50);
          map.set(4, 44);
          map.delete(1);
        }
      })

      .then('should read the same as the reference Map', ({ reference, undoableMap }) => {
        expect([...undoableMap.keys()]).toEqual([3, 2, 5, 4]);
        expectSameAsMap(undoableMap, reference);
      })

      .when('restore() is called', ({ undoableMap }) => undoableMap[Symbol.restore]())

      .then('should read the same as the checkpointed Map', ({ undoableMap }) =>
        expectSameAsMap(
          undoableMap,
          new Map([
            [1, 11],
            [3, 30],
            [4, 40],
            [2, 222]
          ])
        )
      )

      .when('only values are updated and restore() is called', ({ undoableMap }) => {
        undoableMap.set(4, 444);
        undoableMap.set(1, 111);

        return undoableMap[Symbol.restore]();
      })

      .then('should restore the values in-place', ({ undoableMap }) =>
        expectSameAsMap(
          undoableMap,
          new Map([
            [1, 11],
            [3, 30],
            [4, 40],
            [2, 222]
          ])
        )
      )

      .when('clear() is called', ({ undoableMap }) => undoableMap.clear())

      .then('should read the same as an empty Map', ({ undoableMap }) => expectSameAsMap(undoableMap, new Map()))

      .when('keys are set after clear()', ({ undoableMap }) => {
        undoableMap.set(4, 4);
        undoableMap.set(7, 7);
      })

      .then('should read the same as the reference Map', ({ undoableMap }) =>
        expectSameAsMap(
          undoableMap,
          new Map([
            [4, 4],
            [7, 7]
          ])
        )
      )

      .when('restore() is called after clear()', ({ undoableMap }) => undoableMap[Symbol.restore]())

      .then('should restore the checkpointed order', ({ undoableMap }) =>
        expectSameAsMap(
          undoableMap,
          new Map([
            [1, 11],
            [3, 30],
            [4, 40],
            [2, 222]
          ])
        )
      );

    bdd
      .given('an undoable map of 1, 2, 3 with live iterators', () => {
        const undoableMap = new UndoableMap([
          [1, 10],
          [2, 20],
          [3, 30]
        ]);

        return {
          iterators: [undoableMap.entries(), undoableMap.keys(), undoableMap.values()] as const,
          undoableMap
        };
      })

      .when('entries are changed while iterating', ({ iterators, undoableMap }) => {
        const results = iterators.map(iterator => [iterator.next().value]);

        undoableMap.delete(2);
        undoableMap.set(4, 40);
        undoableMap.set(3, 33);
        undoableMap.set(1, 11);

        iterators.forEach((iterator, index) => {
          for (const value of iterator) {
            results[index]?.push(value);
          }
        });

        return results;
      })

      .then('should see dirty changes like a mutable Map', (_, results) => {
        const reference = new Map([
          [1, 10],
          [2, 20],
          [3, 30]
        ]);
        const iterators = [reference.entries(), reference.keys(), reference.values()];
        const expected = iterators.map(iterator => [iterator.next().value]);

        reference.delete(2);
        reference.set(4, 40);
        reference.set(3, 33);
        reference.set(1, 11);

        iterators.forEach((iterator, index) => {
          for (const value of iterator) {
            expected[index]?.push(value);
          }
        });

        expect(results).toEqual(expected);
        expect(results).toEqual([
          [
            [1, 10],
            [3, 33],
            [4, 40]
          ],
          [1, 3, 4],
          [10, 33, 40]
        ]);
      });

    bdd
      .given('an undoable map and a reference Map', () => ({
        reference: new Map<number, number>([
          [0, 0],
          [1, 1],
          [2, 2]
        ]),
        undoableMap: new UndoableMap<number, number>([
          [0, 0],
          [1, 1],
          [2, 2]
        ])
      }))

      .when('random changes, checkpoints and restores are made', ({ reference, undoableMap }) => {
        // Deterministic pseudo-random sequence (linear congruential generator).
        let seed = 1;
        const random = (max: number) => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % max;
        let checkpointed = [...reference];

        for (let step = 0; step < 2_000; step++) {
          const operation = random(20);
          const key = random(10);
          const value = random(3);

          if (operation < 9) {
            reference.set(key, value);
            expect(undoableMap.set(key, value)).toBe(undoableMap);
          } else if (operation < 16) {
            expect(undoableMap.delete(key)).toBe(reference.delete(key));
          } else if (operation < 17) {
            reference.clear();
            undoableMap.clear();
          } else if (operation < 19) {
            undoableMap[Symbol.checkpoint]();
            checkpointed = [...reference];
          } else {
            undoableMap[Symbol.restore]();
            reference.clear();
            checkpointed.forEach(([key, value]) => reference.set(key, value));
          }

          expect([...undoableMap]).toEqual([...reference]);
        }

        expectSameAsMap(undoableMap, reference);

        return checkpointed;
      })

      .then('should always read the same as the reference Map', ({ reference, undoableMap }) =>
        expectSameAsMap(undoableMap, reference)
      )

      .when('restore() is called', ({ undoableMap }, checkpointed) => {
        undoableMap[Symbol.restore]();

        return checkpointed;
      })

      .then('should read the same as the checkpointed entries', ({ undoableMap }, checkpointed) =>
        expectSameAsMap(undoableMap, new Map(checkpointed))
      )
      .and('checkpoint() should have nothing to save', ({ undoableMap }) =>
        expect(undoableMap[Symbol.checkpoint]()).toBe(false)
      );
  },
  facility
);

// Loading another copy of the module, similar to loading 2 versions of the package.
const anotherCopy: typeof import('./UndoableMap.ts') = await import(
  new URL('./UndoableMap.ts?another-copy', import.meta.url).href
);

scenario(
  'UndoableMap with multiple copies of the module',
  bdd => {
    bdd
      .given('a map created by another copy of the module', () => ({ map: new anotherCopy.UndoableMap([['a', 1]]) }))

      .when('checkpoint() is called', ({ map }) => {
        map.set('b', 2);

        return map[Symbol.checkpoint]();
      })

      .then('another copy should be a different module instance', () =>
        expect(anotherCopy.UndoableMap).not.toBe(UndoableMap)
      )
      .and('should be a Map', ({ map }) => expect(map).toBeInstanceOf(Map))
      .and('should not be an instance of the class from this copy', ({ map }) =>
        expect(map).not.toBeInstanceOf(UndoableMap)
      )
      .and('should return true', (_, result) => expect(result).toBe(true))
      .and('should checkpoint the changes', ({ map }) =>
        expect(Array.from(map)).toEqual([
          ['a', 1],
          ['b', 2]
        ])
      )

      .when('restore() is called', ({ map }) => {
        map.delete('a');

        return map[Symbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should restore the changes', ({ map }) =>
        expect(Array.from(map)).toEqual([
          ['a', 1],
          ['b', 2]
        ])
      );
  },
  facility
);
