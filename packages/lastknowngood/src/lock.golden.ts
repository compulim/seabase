import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { LastKnownGoodArray } from './Array.ts';
import { checkpoint, type CheckpointTarget, hasChanges, isLocked, lock, restore, unlock } from './checkpoint.ts';
import { UnorderedMap } from './Map.ts';
import { UnorderedSet } from './Set.ts';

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

function createLocked<T extends CheckpointTarget>(target: T): T {
  lock(target);

  return target;
}

scenario(
  'lock() must be called after checkpoint()',
  bdd => {
    bdd
      .given('a set initially with [1], added [2]', () => {
        const set = new UnorderedSet([1]);

        set.add(2);

        return set;
      })
      .when('lock() is called', set => catchError(() => lock(set)))
      .then('should throw', (_, error) => assert.ok(error instanceof TypeError))
      .when('checkpoint() is called, followed by lock()', set => {
        checkpoint(set);
        lock(set);
      })
      .then('should have values [1, 2]', set => assert.deepEqual(Array.from(set), [1, 2]));
  },
  NodeTest
);

scenario(
  'lock() can be called after restore()',
  bdd => {
    bdd
      .given('a set initially with [1], added [2]', () => {
        const set = new UnorderedSet([1]);

        set.add(2);

        return set;
      })
      .when('restore() is called, followed by lock()', set => {
        restore(set);
        lock(set);
      })
      .then('should have values [1]', set => assert.deepEqual(Array.from(set), [1]));
  },
  NodeTest
);

scenario(
  'Locked object disallows checkpoint() and restore()',
  bdd => {
    bdd
      .given('a locked set initially with [1]', () => createLocked(new UnorderedSet([1])))
      .when.oneOf([
        ['checkpoint() is called', set => catchError(() => checkpoint(set))],
        ['restore() is called', set => catchError(() => restore(set))]
      ])
      .then('should throw', (_, error) => assert.ok(error instanceof TypeError))
      .and('should have values [1]', set => assert.deepEqual(Array.from(set), [1]));
  },
  NodeTest
);

scenario(
  'unlock() allows changes',
  bdd => {
    bdd
      .given('a locked set initially with [1]', () => createLocked(new UnorderedSet([1])))
      .when('unlock() is called, followed by adding 2', set => {
        unlock(set);
        set.add(2);
      })
      .then('should have values [1, 2]', set => assert.deepEqual(Array.from(set), [1, 2]));
  },
  NodeTest
);

scenario(
  'Calling lock() twice is no-op',
  bdd => {
    bdd
      .given('a set initially with [1]', () => new UnorderedSet([1]))
      .when('lock() is called twice, followed by adding 2', set => {
        lock(set);
        lock(set);

        return catchError(() => set.add(2));
      })
      .then('should throw', (_, error) => assert.ok(error instanceof TypeError))
      .and('should have values [1]', set => assert.deepEqual(Array.from(set), [1]));
  },
  NodeTest
);

scenario(
  'Calling unlock() twice is no-op',
  bdd => {
    bdd
      .given('a locked set initially with [1]', () => createLocked(new UnorderedSet([1])))
      .when('unlock() is called twice, followed by adding 2', set => {
        unlock(set);
        unlock(set);
        set.add(2);
      })
      .then('should have values [1, 2]', set => assert.deepEqual(Array.from(set), [1, 2]));
  },
  NodeTest
);

scenario(
  'Locked map disallows calls which could change it',
  bdd => {
    bdd
      .given('a locked map initially with a = 1', () => createLocked(new UnorderedMap([['a', 1]])))
      .when.oneOf([
        ['set() is called with the same value', map => catchError(() => map.set('a', 1))],
        ['set() is called with a different value', map => catchError(() => map.set('a', 2))],
        ['delete() is called with a missing key', map => catchError(() => map.delete('b'))],
        ['clear() is called', map => catchError(() => map.clear())]
      ])
      .then('should throw', (_, error) => assert.ok(error instanceof TypeError))
      .and('should have entries [[a, 1]]', map => assert.deepEqual(Array.from(map), [['a', 1]]));
  },
  NodeTest
);

scenario(
  'Locked set disallows calls which could change it',
  bdd => {
    bdd
      .given('a locked set initially with [1]', () => createLocked(new UnorderedSet([1])))
      .when.oneOf([
        ['add() is called with an existing value', set => catchError(() => set.add(1))],
        ['add() is called with a new value', set => catchError(() => set.add(2))],
        ['delete() is called with a missing value', set => catchError(() => set.delete(2))],
        ['clear() is called', set => catchError(() => set.clear())]
      ])
      .then('should throw', (_, error) => assert.ok(error instanceof TypeError))
      .and('should have values [1]', set => assert.deepEqual(Array.from(set), [1]));
  },
  NodeTest
);

scenario(
  'Locked array disallows calls which could change it',
  bdd => {
    bdd
      .given('a locked array initially with [1]', () => createLocked(LastKnownGoodArray.of(1)))
      .when.oneOf([
        [
          'the same value is assigned',
          array =>
            catchError(() => {
              array[0] = 1;
            })
        ],
        ['copyWithin() is called with an empty range', array => catchError(() => array.copyWithin(0, 1))],
        ['fill() is called with an empty range', array => catchError(() => array.fill(2, 1))],
        ['push() is called with nothing', array => catchError(() => array.push())],
        ['reverse() is called', array => catchError(() => array.reverse())],
        ['sort() is called', array => catchError(() => array.sort())],
        ['splice() is called with nothing', array => catchError(() => array.splice(0, 0))],
        ['unshift() is called with nothing', array => catchError(() => array.unshift())]
      ])
      .then('should throw', (_, error) => assert.ok(error instanceof TypeError))
      .and('should have elements [1]', array => assert.deepEqual(Array.from(array), [1]));
  },
  NodeTest
);

scenario(
  'Locked empty array disallows calls which could change it',
  bdd => {
    bdd
      .given('a locked empty array', () => createLocked(new LastKnownGoodArray()))
      .when.oneOf([
        ['pop() is called', array => catchError(() => array.pop())],
        ['shift() is called', array => catchError(() => array.shift())]
      ])
      .then('should throw', (_, error) => assert.ok(error instanceof TypeError))
      .and('should be empty', array => assert.equal(array.length, 0));
  },
  NodeTest
);

scenario(
  'isLocked() returns whether the object is locked',
  bdd => {
    bdd
      .given('a set initially with [1]', () => new UnorderedSet([1]))
      .when('it is read', () => {})
      .then('isLocked() should return false', set => assert.equal(isLocked(set), false))
      .when('lock() is called', set => lock(set))
      .then('isLocked() should return true', set => assert.equal(isLocked(set), true))
      .when('unlock() is called', set => unlock(set))
      .then('isLocked() should return false', set => assert.equal(isLocked(set), false));
  },
  NodeTest
);

scenario(
  'hasChanges() returns whether lock() can be called',
  bdd => {
    bdd
      .given('a set initially with [1]', () => new UnorderedSet([1]))
      .when('2 is added', set => set.add(2))
      .then('hasChanges() should return true', set => assert.equal(hasChanges(set), true))
      .when('checkpoint() is called', set => checkpoint(set))
      .then('hasChanges() should return false', set => assert.equal(hasChanges(set), false));
  },
  NodeTest
);

scenario(
  'hasChanges() returns true for changes reverted manually',
  bdd => {
    bdd
      .given('a set initially with [1]', () => new UnorderedSet([1]))
      .when('2 is added, followed by deleting 2', set => {
        set.add(2);
        set.delete(2);
      })
      .then('should have values [1]', set => assert.deepEqual(Array.from(set), [1]))
      .and('hasChanges() should return true', set => assert.equal(hasChanges(set), true));
  },
  NodeTest
);
