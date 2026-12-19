import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { LastKnownGoodArray } from './Array.ts';
import { checkpoint, restore } from './checkpoint.ts';

const NodeTest = { afterEach, beforeEach, describe, it };

scenario(
  'Golden stories of Array',
  bdd => {
    bdd
      .given('an empty array', () => new LastKnownGoodArray<number>())
      .when('1, 2, 3 are pushed, then checkpoint() is called', array => {
        array.push(1, 2, 3);
        checkpoint(array);
      })
      .then('should be an array', array => assert.equal(Array.isArray(array), true))
      .and('should read 1, 2, 3', array => assert.deepEqual([...array], [1, 2, 3]))
      .when('modified via indexer, stack/queue methods, and length', array => {
        array[0] = 10;
        array[5] = 6;
        array.unshift(0);
        array.pop();
        array.length = 3;
      })
      .then('should read the changes', array => assert.deepEqual([...array], [0, 10, 2]))
      .when('restore() is called', array => restore(array))
      .then('should revert back to the last checkpoint', array => assert.deepEqual([...array], [1, 2, 3]));

    bdd
      .given('a sparse array with a hole after checkpoint', () => {
        const array = new LastKnownGoodArray<number>(3);

        array[0] = 1;
        array[2] = 3;
        checkpoint(array);

        return array;
      })
      .when('the hole is filled, then restore() is called', array => {
        array[1] = 2;
        restore(array);
      })
      .then('should have the hole again', array => {
        assert.equal(1 in array, false);
        assert.deepEqual(Object.keys(array), ['0', '2']);
      });
  },
  NodeTest
);
