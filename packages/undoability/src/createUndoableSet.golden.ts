import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createUndoableSet } from './createUndoableSet.ts';
import * as Symbol from './symbol.ts';

scenario(
  'Golden stories of UndoableSet',
  bdd => {
    bdd
      .given('an undoable set', () => createUndoableSet<number>())
      .when('add 1 without checkpoint', undoableSet => undoableSet.add(1))
      .then('should dirty read', undoableSet => assert.equal(undoableSet.has(1), true))
      .when('checkpoint', undoableSet => undoableSet[Symbol.checkpoint]())
      .then('checkpoint() should return `true`', (_, outcome) => assert.equal(outcome, true))
      .and('should have 1', undoableSet => assert.deepEqual(Array.from(undoableSet), [1]))
      .when('checkpoint again', undoableSet => undoableSet[Symbol.checkpoint]())
      .then('checkpoint() should return `false`', (_, outcome) => assert.equal(outcome, false))
      .when('restore after checkpoint', undoableSet => undoableSet[Symbol.restore]())
      .then('restore() should return `false`', (_, outcome) => assert.equal(outcome, false))
      .and('should still have 1', undoableSet => assert.deepEqual(Array.from(undoableSet), [1]));

    bdd
      .given('an undoable set with 1 and 2', () => createUndoableSet([1, 2]))
      .when('delete 1 and add 3, then restore', undoableSet => {
        undoableSet.delete(1);
        undoableSet.add(3);

        return undoableSet[Symbol.restore]();
      })
      .then('restore() should return `true`', (_, outcome) => assert.equal(outcome, true))
      .and('should return the original values in order', undoableSet =>
        assert.deepEqual(Array.from(undoableSet), [1, 2])
      );

    bdd
      .given('an undoable set', () => createUndoableSet([1]))
      .when('adding a property', undoableSet => {
        try {
          (undoableSet as unknown as Record<string, unknown>)['value'] = 1;
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should throw TypeError', (_, outcome) => assert.equal(outcome instanceof TypeError, true))
      .and('should not have the property', undoableSet => assert.equal('value' in undoableSet, false));
  },
  { afterEach, beforeEach, describe, it }
);
