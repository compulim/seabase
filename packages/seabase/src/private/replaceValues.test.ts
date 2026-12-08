import { scenario } from '@testduet/given-when-then';
import { createUndoableArray, Symbol as UndoableSymbol } from '@compulim/undoability';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { replaceArrayValues, replaceSetValues } from './replaceValues.ts';

const facility = { afterEach, beforeEach, describe, it };

function captureError(fn: () => void): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }

  return undefined;
}

function validateString(value: unknown): string {
  if (typeof value !== 'string') {
    throw new TypeError('Must be a string');
  }

  return value;
}

/** Returns a set which counts calls to add() and delete(). */
function createCountingSet(values: readonly string[]) {
  const counts = { add: 0, delete: 0 };
  const set = new (class extends Set<string> {
    override add(value: string): this {
      counts.add++;

      return super.add(value);
    }

    override delete(value: string): boolean {
      counts.delete++;

      return super.delete(value);
    }
  })(values);

  counts.add = 0;

  return { counts, set };
}

scenario(
  'replaceArrayValues',
  bdd => {
    bdd
      .given('a checkpointed undoable array', () => {
        const array = createUndoableArray(['a', 'b', 'c']);

        array[UndoableSymbol.checkpoint]();

        return array;
      })

      .when('replaced with same values', array => {
        replaceArrayValues(array, ['a', 'b', 'c'], validateString);

        return array[UndoableSymbol.checkpoint]();
      })

      .then('should not write', (_, changed) => expect(changed).toBe(false))

      .when('replaced with fewer values', array => replaceArrayValues(array, ['a', 'x'], validateString))

      .then('should replace', array => expect(Array.from(array)).toEqual(['a', 'x']))

      .when('replaced with more values', array => replaceArrayValues(array, ['a', 'x', 'y', 'z'], validateString))

      .then('should replace', array => expect(Array.from(array)).toEqual(['a', 'x', 'y', 'z']))

      .when('replaced with itself', array => replaceArrayValues(array, array, validateString))

      .then('should not modify', array => expect(Array.from(array)).toEqual(['a', 'x', 'y', 'z']))

      .when('replaced with an invalid value', array =>
        captureError(() => replaceArrayValues(array, ['b', 1], validateString))
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))
      .and('should not modify', array => expect(Array.from(array)).toEqual(['a', 'x', 'y', 'z']));
  },
  facility
);

scenario(
  'replaceSetValues',
  bdd => {
    bdd
      .given('a set', () => createCountingSet(['a', 'b', 'c']))

      .when('replaced with a Set of same values', ({ set }) =>
        replaceSetValues(set, new Set(['c', 'b', 'a']), 'x', validateString)
      )

      .then('should not modify', ({ counts, set }) => {
        expect(counts).toEqual({ add: 0, delete: 0 });
        expect(Array.from(set)).toEqual(['a', 'b', 'c']);
      })

      .when('replaced with a Set of some values replaced', ({ set }) =>
        replaceSetValues(set, new Set(['b', 'd']), 'x', validateString)
      )

      .then('should only modify changed values', ({ counts, set }) => {
        expect(counts).toEqual({ add: 1, delete: 2 });
        expect(Array.from(set)).toEqual(['b', 'd']);
      })

      .when('replaced with an iterator of itself', ({ set }) =>
        replaceSetValues(set, set.values(), 'x', validateString)
      )

      .then('should not modify', ({ set }) => expect(Array.from(set)).toEqual(['b', 'd']))

      .when('replaced with undefined', ({ set }) => replaceSetValues(set, undefined, 'x', validateString))

      .then('should clear', ({ set }) => expect(set.size).toBe(0))

      .when('replaced with a non-iterable', ({ set }) =>
        captureError(() => replaceSetValues(set, 1, 'x', validateString))
      )

      .then('should throw', (_, error) => expect(error).toEqual(new TypeError('"x" must be iterable')))

      .when('replaced with a Set containing an invalid value', ({ set }) => {
        set.add('a');
        set.add('b');

        return captureError(() => replaceSetValues(set, new Set(['b', 'c', 1]), 'x', validateString));
      })

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))
      .and('should not modify', ({ set }) => expect(Array.from(set)).toEqual(['a', 'b']));
  },
  facility
);
