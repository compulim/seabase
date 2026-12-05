import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createUndoableMap } from './createUndoableMap.ts';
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
      .given('a map of a, b, c', () => ({ map: createUndoableMap(ABC) }))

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
      .given('a map of a, b, c', () => ({ map: createUndoableMap(ABC) }))

      .when('only values are updated and restore() is called', ({ map }) => {
        map.set('b', 20);
        map.set('a', 10);

        return map[Symbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should restore values in-place', ({ map }) => expect(Array.from(map)).toEqual(ABC));

    bdd
      .given('a map of a, b, c', () => ({ map: createUndoableMap(ABC) }))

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
      .given('a map of a, b, c', () => ({ map: createUndoableMap(ABC) }))

      .when('a value is updated then set back', ({ map }) => {
        map.set('a', 10);
        map.set('a', 1);

        return [map[Symbol.checkpoint](), map[Symbol.restore]()];
      })

      .then('should have no changes', (_, results) => expect(results).toEqual([false, false]));

    bdd
      .given('an empty undoable map', () => ({ map: createUndoableMap<string, number>() }))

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
      .given('a map of a, b, c', () => ({ map: createUndoableMap(ABC) }))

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
      .given('a map of a, b, c', () => ({ map: createUndoableMap(ABC) }))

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
        const map = createUndoableMap(ABC);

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
        const map = createUndoableMap(ABC);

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
        map: createUndoableMap<number, string>([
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
      .given('a map with a NaN value', () => ({ map: createUndoableMap([['a', NaN]]) }))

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
          map: createUndoableMap<object, number>([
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
      .given('a map of a, b, c', () => ({ map: createUndoableMap(ABC) }))

      .when('inspected', () => {})

      .then('should have getOrInsert() only if the platform supports it', ({ map }) =>
        expect('getOrInsert' in map).toBe(hasGetOrInsert)
      )
      .and('should have getOrInsertComputed() only if the platform supports it', ({ map }) =>
        expect('getOrInsertComputed' in map).toBe(hasGetOrInsertComputed)
      );

    if (hasGetOrInsert) {
      bdd
        .given('a map of a, b, c', () => ({ map: createUndoableMap(ABC) }))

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
        .given('a map of a, b, c', () => ({ map: createUndoableMap(ABC) }))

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
      .given('an undoable map with entries', () => ({ map: createUndoableMap(ABC) }))

      .when('inspected', () => {})

      .then('should have no own properties', ({ map }) => expect(Reflect.ownKeys(map)).toEqual([]))
      .and('should not expose entries as properties', ({ map }) => {
        expect(Object.keys(map)).toEqual([]);
        expect('a' in map).toBe(false);
      })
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
      .and('should only override mutating members on the prototype', ({ map }) => {
        const prototype = Object.getPrototypeOf(map);

        expect(Object.getPrototypeOf(prototype)).toBe(Map.prototype);
        expect(Reflect.ownKeys(prototype)).toEqual(
          expect.arrayContaining(['clear', 'delete', 'set', Symbol.checkpoint, Symbol.restore])
        );
        expect(Reflect.ownKeys(prototype)).not.toEqual(expect.arrayContaining(['get']));
      })

      .when('an entry is set after inspection', ({ map }) => {
        map.set('d', 4);

        return Reflect.ownKeys(map);
      })

      .then('should still have no own properties', (_, keys) => expect(keys).toEqual([]))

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
        map1: createUndoableMap([['a', 1]]),
        map2: createUndoableMap([['b', 2]])
      }))

      .when(
        'set() of one map is called on another map',
        ({ map1, map2 }) =>
          () =>
            map1.set.call(map2, 'c', 3)
      )

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))

      .when(
        'checkpoint() of one map is called on another map',
        ({ map1, map2 }) =>
          () =>
            map1[Symbol.checkpoint].call(map2)
      )

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError));
  },
  facility
);

scenario(
  'UndoableMap reads dirty changes like a mutable Map',
  bdd => {
    bdd
      .given('an undoable map and a reference Map', () => ({
        reference: new Map<number, number>([
          [0, 0],
          [1, 1],
          [2, 2]
        ]),
        undoableMap: createUndoableMap<number, number>([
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

        return checkpointed;
      })

      .then('should always read the same as the reference Map', ({ reference, undoableMap }) => {
        expect([...undoableMap]).toEqual([...reference]);
        expect(undoableMap.size).toBe(reference.size);
      })

      .when('restore() is called', ({ undoableMap }, checkpointed) => {
        undoableMap[Symbol.restore]();

        return checkpointed;
      })

      .then('should read the same as the checkpointed entries', ({ undoableMap }, checkpointed) =>
        expect([...undoableMap]).toEqual(checkpointed)
      )
      .and('checkpoint() should have nothing to save', ({ undoableMap }) =>
        expect(undoableMap[Symbol.checkpoint]()).toBe(false)
      );
  },
  facility
);

// Loading another copy of the module, similar to loading 2 versions of the package.
const anotherCopy: typeof import('./createUndoableMap.ts') = await import(
  new URL('./createUndoableMap.ts?another-copy', import.meta.url).href
);

scenario(
  'UndoableMap with multiple copies of the module',
  bdd => {
    bdd
      .given('a map created by another copy of the module', () => ({ map: anotherCopy.createUndoableMap([['a', 1]]) }))

      .when('checkpoint() is called', ({ map }) => {
        map.set('b', 2);

        return map[Symbol.checkpoint]();
      })

      .then('another copy should be a different module instance', () =>
        expect(anotherCopy.createUndoableMap).not.toBe(createUndoableMap)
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
