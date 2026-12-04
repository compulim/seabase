import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createUndoableArray } from './createUndoableArray.ts';
import * as Symbol from './symbol.ts';

scenario(
  'Golden stories of UndoableArray',
  bdd => {
    bdd
      .given('an undoable array', () => createUndoableArray<number>())
      .when('push 1 without checkpoint', undoableArray => undoableArray.push(1))
      .then('should dirty read', undoableArray => assert.equal(undoableArray[0], 1))
      .and('should be an array', undoableArray => assert.equal(Array.isArray(undoableArray), true))
      .when('checkpoint', undoableArray => undoableArray[Symbol.checkpoint]())
      .then('checkpoint() should return `true`', (_, outcome) => assert.equal(outcome, true))
      .and('should have 1', undoableArray => assert.deepEqual([...undoableArray], [1]))
      .when('checkpoint again', undoableArray => undoableArray[Symbol.checkpoint]())
      .then('checkpoint() should return `false`', (_, outcome) => assert.equal(outcome, false))
      .when('restore after checkpoint', undoableArray => undoableArray[Symbol.restore]())
      .then('restore() should return `false`', (_, outcome) => assert.equal(outcome, false))
      .and('should still have 1', undoableArray => assert.deepEqual([...undoableArray], [1]));

    bdd
      .given('an undoable array of 1, 2, 3', () => createUndoableArray([1, 2, 3]))
      .when('splice, reverse, then restore', undoableArray => {
        undoableArray.splice(1, 1);
        undoableArray.reverse();

        return undoableArray[Symbol.restore]();
      })
      .then('restore() should return `true`', (_, outcome) => assert.equal(outcome, true))
      .and('should return the original elements in order', undoableArray =>
        assert.deepEqual([...undoableArray], [1, 2, 3])
      );

    bdd
      .given('an undoable array with a hole', () => {
        const initial = [1, 2, 3];

        delete initial[1];

        return createUndoableArray(initial);
      })
      .when('fill the hole, then restore', undoableArray => {
        undoableArray[1] = 2;

        return undoableArray[Symbol.restore]();
      })
      .then('restore() should return `true`', (_, outcome) => assert.equal(outcome, true))
      .and('should have the hole again', undoableArray => {
        assert.equal(1 in undoableArray, false);
        assert.deepEqual(Object.keys(undoableArray), ['0', '2']);
      });
  },
  { afterEach, beforeEach, describe, it }
);
