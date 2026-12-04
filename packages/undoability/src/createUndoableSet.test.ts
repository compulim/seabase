import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createUndoableSet } from './createUndoableSet.ts';
import * as Symbol from './symbol.ts';

const facility = { afterEach, beforeEach, describe, it };

scenario(
  'UndoableSet checkpoint/restore',
  bdd => {
    const changing = bdd
      .given('a set of 1, 2, 3', () => ({ set: createUndoableSet([1, 2, 3]) }))

      .when('values are added and deleted', ({ set }) => {
        set.add(4);
        set.delete(2);
      })

      .then('should be a Set', ({ set }) => {
        expect(set).toBeInstanceOf(Set);
        expect(Object.prototype.toString.call(set)).toBe('[object Set]');
      })
      .and('should dirty read', ({ set }) => {
        expect(set.has(2)).toBe(false);
        expect(set.has(4)).toBe(true);
        expect(set.size).toBe(3);
        expect(Array.from(set)).toEqual([1, 3, 4]);
      })
      .and('Set.prototype methods should dirty read', ({ set }) => {
        expect(Set.prototype.has.call(set, 4)).toBe(true);
        expect(Array.from(Set.prototype.values.call(set))).toEqual([1, 3, 4]);
      });

    changing
      .when('checkpoint() is called', ({ set }) => set[Symbol.checkpoint]())

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should keep the changes', ({ set }) => expect(Array.from(set)).toEqual([1, 3, 4]))

      .when('restore() is called after checkpoint', ({ set }) => set[Symbol.restore]())

      .then('should return false', (_, result) => expect(result).toBe(false))
      .and('should be no-op', ({ set }) => expect(Array.from(set)).toEqual([1, 3, 4]))

      .when('further changes are made and restore() is called', ({ set }) => {
        set.add(5);
        set.delete(1);

        return set[Symbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should undo changes made since the last checkpoint', ({ set }) =>
        expect(Array.from(set)).toEqual([1, 3, 4])
      );

    changing
      .when('restore() is called', ({ set }) => set[Symbol.restore]())

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should undo the changes', ({ set }) => {
        expect(Array.from(set)).toEqual([1, 2, 3]);
        expect(set.size).toBe(3);
      })

      .when('checkpoint() is called after restore', ({ set }) => set[Symbol.checkpoint]())

      .then('should return false', (_, result) => expect(result).toBe(false))
      .and('should keep the initial values', ({ set }) => expect(Array.from(set)).toEqual([1, 2, 3]));

    bdd
      .given('a set of 1, 2, 3', () => ({ set: createUndoableSet([1, 2, 3]) }))

      .when('checkpoint() and restore() are called multiple times without changes', ({ set }) => [
        set[Symbol.checkpoint](),
        set[Symbol.checkpoint](),
        set[Symbol.restore](),
        set[Symbol.restore]()
      ])

      .then('should always return false', (_, results) => expect(results).toEqual([false, false, false, false]));

    bdd
      .given('a set of 1, 2, 3', () => ({ set: createUndoableSet([1, 2, 3]) }))

      .when('existing values are added and missing values are deleted', ({ set }) => [
        set.add(1),
        set.delete(4),
        set[Symbol.checkpoint](),
        set[Symbol.restore]()
      ])

      .then('add() should return the set', ({ set }, [result]) => expect(result).toBe(set))
      .and('delete() should return false', (_, [, result]) => expect(result).toBe(false))
      .and('should have no changes', (_, [, , checkpointResult, restoreResult]) => {
        expect(checkpointResult).toBe(false);
        expect(restoreResult).toBe(false);
      });

    bdd
      .given('an empty undoable set', () => ({ set: createUndoableSet<number>() }))

      .when('a value is added then deleted', ({ set }) => {
        set.add(1);
        set.delete(1);

        return [set[Symbol.checkpoint](), set[Symbol.restore]()];
      })

      .then('should have no changes', (_, results) => expect(results).toEqual([false, false]));
  },
  facility
);

scenario(
  'UndoableSet ordering',
  bdd => {
    bdd
      .given('a set of 1, 2, 3', () => ({ set: createUndoableSet([1, 2, 3]) }))

      .when('a checkpointed value is deleted and re-added', ({ set }) => {
        set.delete(1);
        set.add(1);
      })

      .then('should enumerate the value last', ({ set }) => expect(Array.from(set)).toEqual([2, 3, 1]))

      .when('checkpoint() is called', ({ set }) => set[Symbol.checkpoint]())

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should keep the order', ({ set }) => expect(Array.from(set)).toEqual([2, 3, 1]))

      .when('more changes are made and restore() is called', ({ set }) => {
        set.delete(2);
        set.add(4);
        set.add(2);

        return set[Symbol.restore]();
      })

      .then('should restore the checkpointed order', ({ set }) => expect(Array.from(set)).toEqual([2, 3, 1]));

    bdd
      .given('a set of 1, 2, 3', () => ({ set: createUndoableSet([1, 2, 3]) }))

      .when('values are mixed added, deleted, and re-added then checkpointed', ({ set }) => {
        set.add(4);
        set.delete(2);
        set.add(5);
        set.add(2);
        set.delete(4);
        set.add(4);

        const dirty = Array.from(set);

        set[Symbol.checkpoint]();

        return dirty;
      })

      .then('should enumerate the same order as dirty read', ({ set }, dirty) => {
        expect(dirty).toEqual([1, 3, 5, 2, 4]);
        expect(Array.from(set)).toEqual(dirty);
      })
      .and('restore() after checkpoint should keep the order', ({ set }) => {
        set.add(6);
        set[Symbol.restore]();

        expect(Array.from(set)).toEqual([1, 3, 5, 2, 4]);
      });
  },
  facility
);

scenario(
  'UndoableSet clear()',
  bdd => {
    bdd
      .given('a set of 1, 2, 3 with dirty value 4', () => {
        const set = createUndoableSet([1, 2, 3]);

        set.add(4);

        return { set };
      })

      .when('clear() is called', ({ set }) => set.clear())

      .then('should return undefined', (_, result) => expect(result).toBeUndefined())
      .and('should be empty', ({ set }) => {
        expect(set.size).toBe(0);
        expect(set.has(1)).toBe(false);
        expect(set.has(4)).toBe(false);
      })

      .when('restore() is called', ({ set }) => set[Symbol.restore]())

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should restore the checkpointed values', ({ set }) => expect(Array.from(set)).toEqual([1, 2, 3]))

      .when('clear(), add() and checkpoint() are called', ({ set }) => {
        set.clear();
        set.add(2);

        return set[Symbol.checkpoint]();
      })

      .then('should keep only the new value', ({ set }) => expect(Array.from(set)).toEqual([2]));
  },
  facility
);

scenario(
  'UndoableSet with Set members',
  bdd => {
    bdd
      .given('a set of 1, 2, 3 with changes', () => {
        const set = createUndoableSet([1, 2, 3]);

        set.add(4);
        set.delete(1);

        return { set };
      })

      .when('iterating with forEach(), entries(), keys(), and values()', ({ set }) => {
        const forEachValues: number[] = [];

        set.forEach(value => forEachValues.push(value));

        return {
          entries: Array.from(set.entries()),
          forEach: forEachValues,
          keys: Array.from(set.keys()),
          values: Array.from(set.values())
        };
      })

      .then('should iterate dirty values', (_, result) =>
        expect(result).toEqual({
          entries: [
            [2, 2],
            [3, 3],
            [4, 4]
          ],
          forEach: [2, 3, 4],
          keys: [2, 3, 4],
          values: [2, 3, 4]
        })
      )

      .when('copied into a new Set', ({ set }) => new Set(set))

      .then('should copy dirty values', (_, result) => expect(Array.from(result)).toEqual([2, 3, 4]));

    bdd
      .given('a set of NaN and 0', () => ({ set: createUndoableSet([NaN, 0]) }))

      .when('NaN and -0 are deleted and restored', ({ set }) => {
        const deleted = [set.delete(NaN), set.delete(-0)];

        return { deleted, restored: set[Symbol.restore]() };
      })

      .then('should use SameValueZero', ({ set }, { deleted, restored }) => {
        expect(deleted).toEqual([true, true]);
        expect(restored).toBe(true);
        expect(Array.from(set)).toEqual([NaN, 0]);
      });
  },
  facility
);

scenario(
  'UndoableSet with properties',
  bdd => {
    bdd
      .given('an undoable set', () => ({ set: createUndoableSet([1]) }))

      .when('inspected', () => {})

      .then('should have no own properties', ({ set }) => expect(Reflect.ownKeys(set)).toEqual([]))
      .and('should not be extensible', ({ set }) => expect(Object.isExtensible(set)).toBe(false))
      .and('should have operations as non-own properties', ({ set }) => {
        expect(Symbol.checkpoint in set).toBe(true);
        expect(Symbol.restore in set).toBe(true);
        expect(Object.prototype.hasOwnProperty.call(set, Symbol.checkpoint)).toBe(false);
      })
      .and('should have no enumerable properties', ({ set }) => {
        const keys: string[] = [];

        for (const key in set) {
          keys.push(key);
        }

        expect(keys).toEqual([]);
      })

      .when('a property is assigned', ({ set }) => () => {
        (set as unknown as Record<string, unknown>)['name'] = 'John';
      })

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))

      .when(
        'a property is defined',
        ({ set }) =>
          () =>
            Object.defineProperty(set, 'name', { value: 'John' })
      )

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))

      .when('add() is overwritten', ({ set }) => () => {
        (set as unknown as Record<string, unknown>)['add'] = () => {};
      })

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))

      .when('the prototype is overwritten', ({ set }) => () => {
        (Object.getPrototypeOf(set) as Record<string, unknown>)['add'] = () => {};
      })

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))

      .when(
        'the prototype is changed',
        ({ set }) =>
          () =>
            Object.setPrototypeOf(set, Set.prototype)
      )

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError));

    bdd
      .given('two undoable sets', () => ({ set1: createUndoableSet([1]), set2: createUndoableSet([2]) }))

      .when(
        'add() of one set is called on another set',
        ({ set1, set2 }) =>
          () =>
            set1.add.call(set2, 3)
      )

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))

      .when(
        'checkpoint() of one set is called on another set',
        ({ set1, set2 }) =>
          () =>
            set1[Symbol.checkpoint].call(set2)
      )

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError));
  },
  facility
);

// Loading another copy of the module, similar to loading 2 versions of the package.
const anotherCopy: typeof import('./createUndoableSet.ts') = await import(
  new URL('./createUndoableSet.ts?another-copy', import.meta.url).href
);

scenario(
  'UndoableSet with multiple copies of the module',
  bdd => {
    bdd
      .given('a set created by another copy of the module', () => ({ set: anotherCopy.createUndoableSet([1]) }))

      .when('checkpoint() is called', ({ set }) => {
        set.add(2);

        return set[Symbol.checkpoint]();
      })

      .then('another copy should be a different module instance', () =>
        expect(anotherCopy.createUndoableSet).not.toBe(createUndoableSet)
      )
      .and('should return true', (_, result) => expect(result).toBe(true))
      .and('should checkpoint the changes', ({ set }) => expect(Array.from(set)).toEqual([1, 2]))

      .when('restore() is called', ({ set }) => {
        set.delete(1);

        return set[Symbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should restore the changes', ({ set }) => expect(Array.from(set)).toEqual([1, 2]));
  },
  facility
);
