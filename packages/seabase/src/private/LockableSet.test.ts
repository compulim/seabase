import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Symbol as UndoableSymbol, UndoableSet } from '@compulim/undoability';
import { createLockableSet, type LockableSet } from './LockableSet.ts';

const facility = { afterEach, beforeEach, describe, it };

function checkpoint(set: LockableSet<unknown>): boolean {
  return set[UndoableSymbol.checkpoint]();
}

function restore(set: LockableSet<unknown>): boolean {
  return set[UndoableSymbol.restore]();
}

function captureError(fn: () => void): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }

  return undefined;
}

function createSet() {
  const state = { writable: true };
  const set = createLockableSet(
    {
      assertWritable: () => {
        if (!state.writable) {
          throw new Error('Not writable');
        }
      },
      validate: value => {
        if (typeof value !== 'string') {
          throw new TypeError('Must be a string');
        }

        return value;
      }
    },
    ['a', 'b']
  );

  return { set, state };
}

scenario(
  'LockableSet',
  bdd => {
    bdd
      .given('a set', () => createSet())

      .when('it is read', () => {})

      .then('should be instance of Set', ({ set }) => expect(set).toBeInstanceOf(Set))
      .and('should have initial values', ({ set }) => expect(Array.from(set)).toEqual(['a', 'b']))
      .and('should have no changes', ({ set }) => expect(checkpoint(set)).toBe(false))
      .and('should not be constructed by userland', ({ set }) =>
        expect(() => new (set.constructor as new () => unknown)()).toThrow('Illegal constructor')
      )

      .when('an existing value is added', ({ set }) => {
        set.add('a');

        return checkpoint(set);
      })

      .then('should have no changes', (_, changed) => expect(changed).toBe(false))

      .when('a non-existing value is deleted', ({ set }) => set.delete('z'))

      .then('should return false', (_, deleted) => expect(deleted).toBe(false))
      .and('should have no changes', ({ set }) => expect(checkpoint(set)).toBe(false))

      .when('an invalid value is added', ({ set }) => captureError(() => set.add(1 as unknown as string)))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))
      .and('should have no changes', ({ set }) => expect(checkpoint(set)).toBe(false))

      .when('modified while not writable', ({ set, state }) => {
        state.writable = false;

        return [captureError(() => set.add('c')), captureError(() => set.delete('a')), captureError(() => set.clear())];
      })

      .then('should throw', (_, errors) => errors.forEach(error => expect(error).toBeInstanceOf(Error)))
      .and('should not modify', ({ set }) => expect(Array.from(set)).toEqual(['a', 'b']));
  },
  facility
);

scenario(
  'LockableSet restore',
  bdd => {
    bdd
      .given('a set', () => createSet())

      .when('modified and restored', ({ set }) => {
        set.delete('a');
        set.add('c');
        set.add('a');

        return restore(set);
      })

      .then('should return true', (_, restored) => expect(restored).toBe(true))
      .and('should restore values in order', ({ set }) => expect(Array.from(set)).toEqual(['a', 'b']))

      .when('cleared and checkpointed', ({ set }) => {
        set.clear();

        return checkpoint(set);
      })

      .then('should return true', (_, changed) => expect(changed).toBe(true))
      .and('should not restore', ({ set }) => {
        expect(restore(set)).toBe(false);
        expect(set.size).toBe(0);
      });
  },
  facility
);

scenario(
  'LockableSet is an UndoableSet',
  bdd => {
    bdd
      .given('a set', () => createSet())

      .when('inspected', () => {})

      .then('should be an instance of UndoableSet and Set', ({ set }) => {
        expect(set).toBeInstanceOf(UndoableSet);
        expect(set).toBeInstanceOf(Set);
      })
      .and('should have no own properties', ({ set }) => expect(Reflect.ownKeys(set)).toEqual([]))
      .and('should not be extensible', ({ set }) => expect(Object.isExtensible(set)).toBe(false))
      .and('should have a frozen prototype', ({ set }) =>
        expect(Object.isFrozen(Object.getPrototypeOf(set))).toBe(true)
      )
      .and('should not be constructible via constructor', ({ set }) => {
        const Constructor = set.constructor as new () => unknown;

        expect(() => new Constructor()).toThrow(TypeError);
      });
  },
  facility
);
