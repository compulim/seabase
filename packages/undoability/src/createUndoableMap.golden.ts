import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createUndoableMap } from './createUndoableMap.ts';
import * as Symbol from './symbol.ts';

scenario(
  'Golden stories of UndoableMap',
  bdd => {
    bdd
      .given('an undoable map', () => createUndoableMap<string, number>())
      .when('set a to 1 without checkpoint', undoableMap => undoableMap.set('a', 1))
      .then('should dirty read', undoableMap => assert.equal(undoableMap.get('a'), 1))
      .when('checkpoint', undoableMap => undoableMap[Symbol.checkpoint]())
      .then('checkpoint() should return `true`', (_, outcome) => assert.equal(outcome, true))
      .and('should have a', undoableMap => assert.deepEqual(Array.from(undoableMap), [['a', 1]]))
      .when('checkpoint again', undoableMap => undoableMap[Symbol.checkpoint]())
      .then('checkpoint() should return `false`', (_, outcome) => assert.equal(outcome, false))
      .when('restore after checkpoint', undoableMap => undoableMap[Symbol.restore]())
      .then('restore() should return `false`', (_, outcome) => assert.equal(outcome, false))
      .and('should still have a', undoableMap => assert.deepEqual(Array.from(undoableMap), [['a', 1]]));

    bdd
      .given('an undoable map with a and b', () =>
        createUndoableMap([
          ['a', 1],
          ['b', 2]
        ])
      )
      .when('delete a, update b and set c, then restore', undoableMap => {
        undoableMap.delete('a');
        undoableMap.set('b', 20);
        undoableMap.set('c', 3);

        return undoableMap[Symbol.restore]();
      })
      .then('restore() should return `true`', (_, outcome) => assert.equal(outcome, true))
      .and('should return the original entries in order', undoableMap =>
        assert.deepEqual(Array.from(undoableMap), [
          ['a', 1],
          ['b', 2]
        ])
      );

    bdd
      .given('an undoable map', () => createUndoableMap([['a', 1]]))
      .when('adding a property', undoableMap => {
        try {
          (undoableMap as unknown as Record<string, unknown>)['value'] = 1;
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should throw TypeError', (_, outcome) => assert.equal(outcome instanceof TypeError, true))
      .and('should not have the property', undoableMap => assert.equal('value' in undoableMap, false))
      .and('should have no own keys', undoableMap => assert.deepEqual(Reflect.ownKeys(undoableMap), []));
  },
  { afterEach, beforeEach, describe, it }
);
