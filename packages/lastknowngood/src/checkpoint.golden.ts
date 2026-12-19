import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Array as LastKnownGoodArray } from './index.ts';
import { checkpoint, lock, restore, unlock, type CheckpointTarget } from './checkpoint.ts';
import { UnorderedMap } from './Map.ts';
import { UnorderedSet } from './Set.ts';

const NodeTest = { afterEach, beforeEach, describe, it };

scenario(
  'Golden stories of checkpoint() and restore()',
  bdd => {
    bdd
      .given('a native Map', () => new Map() as unknown as CheckpointTarget)
      .when('it is read', () => {})
      .then('checkpoint() should throw TypeError', map => assert.throws(() => checkpoint(map), TypeError))
      .and('restore() should throw TypeError', map => assert.throws(() => restore(map), TypeError))
      .and('lock() should throw TypeError', map => assert.throws(() => lock(map), TypeError))
      .and('unlock() should throw TypeError', map => assert.throws(() => unlock(map), TypeError));
  },
  NodeTest
);

scenario(
  'Golden stories of initial values',
  bdd => {
    bdd
      .given('a set of 1', () => new UnorderedSet([1]))
      .when('restore() is called', set => restore(set))
      .then('should read 1 because initial values are checked-in', set => assert.deepEqual(Array.from(set), [1]));

    bdd
      .given('a map of a = 1', () => new UnorderedMap([['a', 1]]))
      .when('restore() is called', map => restore(map))
      .then('should read a = 1 because initial values are checked-in', map =>
        assert.deepEqual(Array.from(map), [['a', 1]])
      );

    bdd
      .given('an array of 1, 2', () => LastKnownGoodArray.from([1, 2]))
      .when('restore() is called', array => restore(array))
      .then('should read 1, 2 because initial values are checked-in', array => assert.deepEqual([...array], [1, 2]));

    bdd
      .given('a set of 1', () => new UnorderedSet([1]))
      .when('lock() is called', set => lock(set))
      .then('should not throw because initial values are checked-in', set => assert.ok(set));
  },
  NodeTest
);
