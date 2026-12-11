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

function sorted(map: Map<string, number>): Entry[] {
  return Array.from(map).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
}

scenario(
  'UndoableUnorderedMap checkpoint/restore',
  bdd => {
    const changing = bdd
      .given('a map of a, b, c', () => ({ map: new UndoableUnorderedMap(ABC) }))

      .when('entries are set, updated, and deleted', ({ map }) => {
        map.set('d', 4);
        map.set('a', 10);
        map.delete('b');
      })

      .then('should be a Map', ({ map }) => expect(map).toBeInstanceOf(Map))
      .and('should not be an UndoableMap', ({ map }) => expect(map).not.toBeInstanceOf(UndoableMap))
      .and('should dirty read in native Map order', ({ map }) =>
        expect(Array.from(map)).toEqual([
          ['a', 10],
          ['c', 3],
          ['d', 4]
        ])
      );

    changing
      .when('checkpoint() is called', ({ map }) => map[Symbol.checkpoint]())

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should keep the changes', ({ map }) =>
        expect(sorted(map)).toEqual([
          ['a', 10],
          ['c', 3],
          ['d', 4]
        ])
      )

      .when('further changes are made and restore() is called', ({ map }) => {
        map.set('e', 5);
        map.set('c', 30);
        map.delete('a');

        return map[Symbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should undo changes made since the last checkpoint', ({ map }) =>
        expect(sorted(map)).toEqual([
          ['a', 10],
          ['c', 3],
          ['d', 4]
        ])
      );

    changing
      .when('restore() is called', ({ map }) => map[Symbol.restore]())

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should undo the changes', ({ map }) => {
        expect(sorted(map)).toEqual(ABC);
        expect(map.size).toBe(3);
      })
      .and('should not keep the order, deleted key should be restored to the end', ({ map }) =>
        expect(Array.from(map.keys())).toEqual(['a', 'c', 'b'])
      )

      .when('checkpoint() is called after restore', ({ map }) => map[Symbol.checkpoint]())

      .then('should return false', (_, result) => expect(result).toBe(false));

    bdd
      .given('a map of a, b, c', () => ({ map: new UndoableUnorderedMap(ABC) }))

      .when('a key is deleted and set back to the checkpointed value', ({ map }) => {
        map.delete('a');
        map.set('a', 1);

        return [map[Symbol.checkpoint](), map[Symbol.restore]()];
      })

      .then('should have no changes', (_, result) => expect(result).toEqual([false, false]))
      .and('should have the same entries', ({ map }) => expect(sorted(map)).toEqual(ABC));

    bdd
      .given('a map of a, b, c', () => ({ map: new UndoableUnorderedMap(ABC) }))

      .when('a key is deleted, set to another value, and checkpointed', ({ map }) => {
        map.delete('a');
        map.set('a', 10);
        map[Symbol.checkpoint]();
        map.set('a', 100);

        return map[Symbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should restore to the checkpointed value', ({ map }) => expect(map.get('a')).toBe(10));

    bdd
      .given('a map of a, b, c', () => ({ map: new UndoableUnorderedMap(ABC) }))

      .when('a key is deleted, set again, deleted again, and restored', ({ map }) => {
        map.delete('a');
        map.set('a', 10);
        map.delete('a');

        return map[Symbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should restore the entries', ({ map }) => expect(sorted(map)).toEqual(ABC));

    bdd
      .given('a map of a, b, c', () => ({ map: new UndoableUnorderedMap(ABC) }))

      .when('the map is cleared and restored', ({ map }) => {
        map.clear();

        return map[Symbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should restore the entries', ({ map }) => expect(sorted(map)).toEqual(ABC));
  },
  facility
);
