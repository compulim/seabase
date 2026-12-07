import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createUndoableSet, UndoableSet } from './createUndoableSet.ts';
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

      .when('add() of one set is called on another set', ({ set1, set2 }) => {
        // Methods are shared on the prototype, same as `Set.prototype.add.call(otherSet)`.
        set1.add.call(set2, 3);
      })

      .then('should add to the other set', ({ set1, set2 }) => {
        expect(Array.from(set1)).toEqual([1]);
        expect(Array.from(set2)).toEqual([2, 3]);
      })

      .when('restore() of one set is called on another set', ({ set1, set2 }) => set1[Symbol.restore].call(set2))

      .then('should return `true`', (_, outcome) => expect(outcome).toBe(true))
      .and('should restore the other set', ({ set1, set2 }) => {
        expect(Array.from(set1)).toEqual([1]);
        expect(Array.from(set2)).toEqual([2]);
      });

    bdd
      .given('an undoable set and a Set', () => ({ plainSet: new Set([1]), set: createUndoableSet([1]) }))

      .when(
        'add() of the undoable set is called on the Set',
        ({ plainSet, set }) =>
          () =>
            set.add.call(plainSet, 2)
      )

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))
      .and('should not modify the Set', ({ plainSet }) => expect(Array.from(plainSet)).toEqual([1]))

      .when(
        'checkpoint() of the undoable set is called on the Set',
        ({ plainSet, set }) =>
          () =>
            set[Symbol.checkpoint].call(plainSet)
      )

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError));

    bdd
      .given('a subclass of undoable set', () => {
        class LoggingSet<T> extends UndoableSet<T> {
          readonly log: unknown[] = [];

          override add(value: T): this {
            this.log.push(value);

            return super.add(value);
          }
        }

        return { set: new LoggingSet([1]) };
      })

      .when('a value is added and then restored', ({ set }) => {
        set.add(2);

        return set[Symbol.restore]();
      })

      .then('should call the override', ({ set }) => expect(set.log).toEqual([2]))
      .and('should restore', ({ set }, outcome) => {
        expect(outcome).toBe(true);
        expect(Array.from(set)).toEqual([1]);
      })
      .and('should be an instance of UndoableSet', ({ set }) => expect(set).toBeInstanceOf(UndoableSet))
      .and('should not be prevented from extensions by UndoableSet', ({ set }) =>
        expect(Object.isExtensible(set)).toBe(true)
      );

    bdd
      .given('an unmodified undoable set', () => createUndoableSet([1, 2]))

      .when('checkpoint() and restore() are called', set => [set[Symbol.checkpoint](), set[Symbol.restore]()])

      .then('should return `false`', (_, outcome) => expect(outcome).toEqual([false, false]))

      .when('the same value is added and a missing value is deleted', set => [set.add(1) === set, set.delete(3)])

      .then('should return as Set', (_, outcome) => expect(outcome).toEqual([true, false]))
      .and('restore() should return `false`', set => expect(set[Symbol.restore]()).toBe(false));
  },
  facility
);

/** Asserts all read members of the undoable set behave the same as the reference `Set`, including iteration order. */
function expectSameAsSet(undoableSet: Set<number>, reference: Set<number>): void {
  const other = new Set([0, 2, 4, 6, 8]);

  for (let value = -1; value <= 10; value++) {
    expect(undoableSet.has(value)).toBe(reference.has(value));
  }

  expect(undoableSet.size).toBe(reference.size);
  expect([...undoableSet]).toEqual([...reference]);
  expect(Array.from(undoableSet[globalThis.Symbol.iterator]())).toEqual([...reference]);
  expect(Array.from(undoableSet.entries())).toEqual(Array.from(reference.entries()));
  expect(Array.from(undoableSet.keys())).toEqual(Array.from(reference.keys()));
  expect(Array.from(undoableSet.values())).toEqual(Array.from(reference.values()));

  const forEachCalls: unknown[][] = [];

  undoableSet.forEach((value, key, set) => forEachCalls.push([value, key, set === undoableSet]));

  expect(forEachCalls).toEqual([...reference].map(value => [value, value, true]));

  // Undoable set as `this`.
  expect([...undoableSet.union(other)]).toEqual([...reference.union(other)]);
  expect([...undoableSet.intersection(other)]).toEqual([...reference.intersection(other)]);
  expect([...undoableSet.difference(other)]).toEqual([...reference.difference(other)]);
  expect([...undoableSet.symmetricDifference(other)]).toEqual([...reference.symmetricDifference(other)]);
  expect(undoableSet.isSubsetOf(other)).toBe(reference.isSubsetOf(other));
  expect(undoableSet.isSupersetOf(other)).toBe(reference.isSupersetOf(other));
  expect(undoableSet.isDisjointFrom(other)).toBe(reference.isDisjointFrom(other));

  // Undoable set as argument.
  expect([...other.union(undoableSet)]).toEqual([...other.union(reference)]);
  expect([...other.intersection(undoableSet)]).toEqual([...other.intersection(reference)]);
  expect([...other.difference(undoableSet)]).toEqual([...other.difference(reference)]);
  expect([...other.symmetricDifference(undoableSet)]).toEqual([...other.symmetricDifference(reference)]);
  expect(other.isSubsetOf(undoableSet)).toBe(other.isSubsetOf(reference));
  expect(other.isSupersetOf(undoableSet)).toBe(other.isSupersetOf(reference));
  expect(other.isDisjointFrom(undoableSet)).toBe(other.isDisjointFrom(reference));

  // Copies.
  expect([...new Set(undoableSet)]).toEqual([...reference]);
  expect(Array.from(undoableSet)).toEqual(Array.from(reference));
}

scenario(
  'UndoableSet reads dirty changes like a mutable Set',
  bdd => {
    bdd
      .given('an undoable set and a reference Set of 1, 2, 3', () => ({
        reference: new Set([1, 2, 3]),
        undoableSet: createUndoableSet([1, 2, 3])
      }))

      .when('a new value is added', ({ reference, undoableSet }) => {
        reference.add(4);
        undoableSet.add(4);
      })

      .then('should read the same as the reference Set', ({ reference, undoableSet }) => {
        expect([...undoableSet]).toEqual([1, 2, 3, 4]);
        expectSameAsSet(undoableSet, reference);
      })

      .when('a checkpointed value is deleted', ({ reference, undoableSet }) => {
        reference.delete(2);
        undoableSet.delete(2);
      })

      .then('should read the same as the reference Set', ({ reference, undoableSet }) => {
        expect([...undoableSet]).toEqual([1, 3, 4]);
        expectSameAsSet(undoableSet, reference);
      })

      .when('the deleted value is re-added', ({ reference, undoableSet }) => {
        reference.add(2);
        undoableSet.add(2);
      })

      .then('should enumerate the re-added value last', ({ reference, undoableSet }) => {
        expect([...undoableSet]).toEqual([1, 3, 4, 2]);
        expectSameAsSet(undoableSet, reference);
      })

      .when('the first value is deleted and re-added', ({ reference, undoableSet }) => {
        reference.delete(1);
        reference.add(1);
        undoableSet.delete(1);
        undoableSet.add(1);
      })

      .then('should enumerate the re-added value last', ({ reference, undoableSet }) => {
        expect([...undoableSet]).toEqual([3, 4, 2, 1]);
        expectSameAsSet(undoableSet, reference);
      })

      .when('checkpoint() is called', ({ undoableSet }) => undoableSet[Symbol.checkpoint]())

      .then('should keep the dirty order', ({ reference, undoableSet }) => {
        expect([...undoableSet]).toEqual([3, 4, 2, 1]);
        expectSameAsSet(undoableSet, reference);
      })

      .when('more changes are made', ({ reference, undoableSet }) => {
        for (const set of [reference, undoableSet]) {
          set.delete(4);
          set.add(5);
          set.add(4);
          set.delete(3);
        }
      })

      .then('should read the same as the reference Set', ({ reference, undoableSet }) => {
        expect([...undoableSet]).toEqual([2, 1, 5, 4]);
        expectSameAsSet(undoableSet, reference);
      })

      .when('restore() is called', ({ undoableSet }) => undoableSet[Symbol.restore]())

      .then('should read the same as the checkpointed Set', ({ undoableSet }) => {
        expect([...undoableSet]).toEqual([3, 4, 2, 1]);
        expectSameAsSet(undoableSet, new Set([3, 4, 2, 1]));
      })

      .when('clear() is called', ({ undoableSet }) => undoableSet.clear())

      .then('should read the same as an empty Set', ({ undoableSet }) => expectSameAsSet(undoableSet, new Set()))

      .when('values are added after clear()', ({ undoableSet }) => {
        undoableSet.add(4);
        undoableSet.add(7);
      })

      .then('should read the same as the reference Set', ({ undoableSet }) => {
        expect([...undoableSet]).toEqual([4, 7]);
        expectSameAsSet(undoableSet, new Set([4, 7]));
      })

      .when('restore() is called after clear()', ({ undoableSet }) => undoableSet[Symbol.restore]())

      .then('should restore the checkpointed order', ({ undoableSet }) => {
        expect([...undoableSet]).toEqual([3, 4, 2, 1]);
        expectSameAsSet(undoableSet, new Set([3, 4, 2, 1]));
      });

    bdd
      .given('an undoable set of 1, 2, 3 with a live iterator', () => {
        const undoableSet = createUndoableSet([1, 2, 3]);

        return { iterator: undoableSet.values(), undoableSet };
      })

      .when('values are changed while iterating', ({ iterator, undoableSet }) => {
        const values = [iterator.next().value];

        undoableSet.delete(2);
        undoableSet.add(4);
        undoableSet.add(1);

        for (const value of iterator) {
          values.push(value);
        }

        return values;
      })

      .then('should see dirty changes like a mutable Set', (_, values) => {
        const reference = new Set([1, 2, 3]);
        const iterator = reference.values();
        const expected = [iterator.next().value];

        reference.delete(2);
        reference.add(4);
        reference.add(1);

        for (const value of iterator) {
          expected.push(value);
        }

        expect(values).toEqual(expected);
        expect(values).toEqual([1, 3, 4]);
      });

    bdd
      .given('an undoable set and a reference Set', () => ({
        reference: new Set<number>([0, 1, 2, 3, 4]),
        undoableSet: createUndoableSet<number>([0, 1, 2, 3, 4])
      }))

      .when('random changes, checkpoints and restores are made', ({ reference, undoableSet }) => {
        // Deterministic pseudo-random sequence (linear congruential generator).
        let seed = 1;
        const random = (max: number) => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % max;
        let checkpointed = [...reference];

        for (let step = 0; step < 1_000; step++) {
          const operation = random(20);
          const value = random(10);

          if (operation < 8) {
            reference.add(value);
            undoableSet.add(value);
          } else if (operation < 16) {
            expect(undoableSet.delete(value)).toBe(reference.delete(value));
          } else if (operation < 17) {
            reference.clear();
            undoableSet.clear();
          } else if (operation < 19) {
            undoableSet[Symbol.checkpoint]();
            checkpointed = [...reference];
          } else {
            undoableSet[Symbol.restore]();
            reference.clear();
            checkpointed.forEach(value => reference.add(value));
          }

          expect([...undoableSet]).toEqual([...reference]);
        }

        expectSameAsSet(undoableSet, reference);
      })

      .then('should always read the same as the reference Set', ({ reference, undoableSet }) =>
        expectSameAsSet(undoableSet, reference)
      );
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
