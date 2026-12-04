import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { commitSymbol, createUndoable, rollbackSymbol } from './createUndoable.ts';

scenario(
  'Golden stories',
  bdd => {
    type MyValue = { value?: number | undefined };

    bdd
      .given('an undoable', () => createUndoable<MyValue>())
      .when('read property "value"', undoable => undoable.value)
      .then('should return `undefined`', (_, outcome) => assert.equal(outcome, undefined))
      .when('set "value" without commit', undoable => {
        undoable.value = 123;
      })
      .then('should dirty read `123`', undoable => assert.equal(undoable.value, 123))
      .when('committed', undoable => undoable[commitSymbol]())
      .then('should return `123`', undoable => assert.equal(undoable.value, 123))
      .and('commit() should return `true`', (_, outcome) => assert.equal(outcome, true))
      .when('commit again', undoable => undoable[commitSymbol]())
      .then('commit() should return `false`', (_, outcome) => assert.equal(outcome, false))
      .when('rollback after commit', undoable => undoable[rollbackSymbol]())
      .then('rollback() should return `false`', (_, outcome) => assert.equal(outcome, false))
      .and('should be no-op and still return `123`', undoable => assert.equal(undoable.value, 123));

    bdd
      .given('an undoable with value 1', () => createUndoable<MyValue>({ value: 1 }))
      .and('assigned with value 2', undoable => {
        undoable.value = 2;

        return undoable;
      })
      .when('rollback', undoable => undoable[rollbackSymbol]())
      .then('rollback() should return `true`', (_, outcome) => assert.equal(outcome, true))
      .and('should return the original value', undoable => assert.equal(undoable.value, 1))
      .when('rollback again', undoable => undoable[rollbackSymbol]())
      .then('rollback() should return `false`', (_, outcome) => assert.equal(outcome, false))
      .when('commit is called', undoable => undoable[rollbackSymbol]())
      .then('commit() should return `false`', (_, outcome) => assert.equal(outcome, false));

    bdd
      .given('an undoable with value 1', () => createUndoable<MyValue>({ value: 1 }))
      .when('deleting property "value" without commit', undoable => {
        delete undoable.value;
      })
      .then('should be deleted', undoable => assert.equal('value' in undoable, false))
      .when('rollback', undoable => undoable[rollbackSymbol]())
      .then('should be restored', undoable => assert.equal(undoable.value, 1));

    bdd
      .given('an undoable with value 1', () => createUndoable<MyValue>({ value: 1 }))
      .when('defining a getter', undoable => {
        try {
          Object.defineProperty(undoable, 'value', { get: () => 2 });
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should have thrown', (_, error) => assert(error instanceof TypeError))
      .and('should not be modified', undoable => assert.equal(undoable.value, 1));

    bdd
      .given('an undoable with "toJSON" property', () => {
        const toJSON = () => ({
          boolean: true,
          number: 123,
          string: 'Hello, World!'
        });
        const toJSONMock = mock.fn(toJSON);

        const undoable = createUndoable({ toJSON: toJSONMock as typeof toJSON });

        return { toJSONMock, undoable };
      })
      .when('JSON.stringify() is called', ({ undoable }) => JSON.stringify(undoable))
      .then('should have called toJSON()', ({ toJSONMock }) => assert.equal(toJSONMock.mock.callCount(), 1))
      .and('should serialize the outcome of toJSON()', (_, outcome) =>
        assert.equal(outcome, '{"boolean":true,"number":123,"string":"Hello, World!"}')
      );

    // Repeated commit.
    bdd
      .given('an undoable with value 1', () => createUndoable<MyValue>({ value: 1 }))
      .when('commit', undoable => undoable[commitSymbol]())
      .then('should return `false`', (_, outcome) => assert.equal(outcome, false));

    bdd
      .given('an undoable with value 1', () => createUndoable<MyValue>({ value: 1 }))
      .and('value is set to 2', undoable => {
        undoable.value = 2;

        return undoable;
      })
      .when('commit', undoable => undoable[commitSymbol]())
      .then('should return `true`', (_, outcome) => assert.equal(outcome, true))
      .when('commit again', undoable => undoable[commitSymbol]())
      .then('should return `false`', (_, outcome) => assert.equal(outcome, false))
      .when('rollback', undoable => undoable[rollbackSymbol]())
      .then('should return `false`', (_, outcome) => assert.equal(outcome, false));

    // Repeated rollback.
    bdd
      .given('an undoable with value 1', () => createUndoable<MyValue>({ value: 1 }))
      .when('rollback', undoable => undoable[rollbackSymbol]())
      .then('should return `false`', (_, outcome) => assert.equal(outcome, false));

    bdd
      .given('an undoable with value 1', () => createUndoable<MyValue>({ value: 1 }))
      .and('value is set to 2', undoable => {
        undoable.value = 2;

        return undoable;
      })
      .when('rollback', undoable => undoable[rollbackSymbol]())
      .then('should return `true`', (_, outcome) => assert.equal(outcome, true))
      .and('should have value of 1', undoable => assert.equal(undoable.value, 1))
      .when('rollback again', undoable => undoable[rollbackSymbol]())
      .then('should return `false`', (_, outcome) => assert.equal(outcome, false))
      .when('commit', undoable => undoable[commitSymbol]())
      .then('should return `false`', (_, outcome) => assert.equal(outcome, false));

    // Reflect.ownKeys() order.
    bdd
      .given('an undoable with 2 properties', () => createUndoable<{ one?: number; two?: number }>({ one: 1, two: 2 }))
      .and('property "one" is deleted', undoable => {
        delete undoable.one;

        return undoable;
      })
      .and('property "one" is re-added', undoable => {
        undoable.one = 10;

        return undoable;
      })
      .when('Reflect.ownKeys() is called', undoable => Reflect.ownKeys(undoable))
      .then('should return ["two", "one"]', (_, outcome) => assert.deepEqual(outcome, ['two', 'one']));

    // Object.seal() should throw.
    bdd
      .given('an undoable with value 1', () => createUndoable<MyValue>({ value: 1 }))
      .when('Object.seal() is called', undoable => {
        try {
          Object.seal(undoable);
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should throw', (_, outcome) => assert(outcome instanceof TypeError))
      .and('should say "Cannot prevent extensions on an undoable object"', (_, outcome) =>
        assert.equal((outcome as TypeError).message.startsWith('Cannot prevent extensions on an undoable object'), true)
      );

    // Object.freeze() should throw.
    bdd
      .given('an undoable with value 1', () => createUndoable<MyValue>({ value: 1 }))
      .when('Object.freeze() is called', undoable => {
        try {
          Object.freeze(undoable);
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should throw', (_, outcome) => assert(outcome instanceof TypeError))
      .and('should say "Cannot prevent extensions on an undoable object"', (_, outcome) =>
        // Object.freeze() will do Object.seal() first.
        assert.equal((outcome as TypeError).message.startsWith('Cannot prevent extensions on an undoable object'), true)
      );

    // Object.defineProperty() with a getter should throw.
    bdd
      .given('an undoable with value 1', () => createUndoable<MyValue>({ value: 1 }))
      .when('Object.defineProperty() is called with a getter', undoable => {
        try {
          Object.defineProperty(undoable, 'value', {
            get() {
              return 2;
            }
          });
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should throw', (_, outcome) => assert(outcome instanceof TypeError))
      .and('should say "Accessor property is not supported"', (_, outcome) =>
        assert.equal((outcome as TypeError).message.startsWith('Accessor property is not supported'), true)
      );

    // Object.defineProperty() with read-only should throw as we currently not supporting it.
    // We could support it in future.
    bdd
      .given('an undoable with value 1', () => createUndoable<MyValue>({ value: 1 }))
      .when('Object.defineProperty() is called with a read-only value', undoable => {
        try {
          Object.defineProperty(undoable, 'value', { value: 1, writable: false });
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should throw', (_, outcome) => assert(outcome instanceof TypeError))
      .and('should say "Property must be configurable, enumerable, and writable"', (_, outcome) =>
        assert.equal(
          (outcome as TypeError).message.startsWith('Property must be configurable, enumerable, and writable'),
          true
        )
      );

    // Object.defineProperty() with new value should work.
    bdd
      .given('an undoable with value 1', () => createUndoable<MyValue>({ value: 1 }))
      .when('Object.defineProperty() is called with a new value of 2', undoable =>
        Object.defineProperty(undoable, 'value', { value: 2, writable: true })
      )
      .then('should return 2', undoable => assert.equal(undoable.value, 2))
      .when('rollback', undoable => undoable[rollbackSymbol]())
      .then('rollback() should return true', (_, outcome) => assert.equal(outcome, true))
      .and('should return 1', undoable => assert.equal(undoable.value, 1));
  },
  { afterEach, beforeEach, describe, it }
);
