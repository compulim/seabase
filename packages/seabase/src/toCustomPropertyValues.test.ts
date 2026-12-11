import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { toCustomPropertyValues } from './toCustomPropertyValues.ts';

const facility = { afterEach, beforeEach, describe, it };

scenario(
  'toCustomPropertyValues() with holes or undefined',
  bdd => {
    bdd
      .given('a value', () => {})

      .when.oneOf<{ expected: readonly unknown[]; value: unknown }>([
        [
          'having holes and undefined',
          // eslint-disable-next-line no-sparse-arrays
          () => ({ expected: ['a', 'b'], value: ['a', , undefined, 'b'] })
        ],
        [
          'having a huge length',
          () => {
            const value: string[] = ['a'];

            value[4_000_000_000] = 'b';

            return { expected: ['a', 'b'], value };
          }
        ],
        [
          'having a non-enumerable element after many holes',
          () => {
            const value: string[] = ['a'];

            Object.defineProperty(value, 2_000, { configurable: true, value: 'x', writable: true });

            return { expected: ['a', 'x'], value };
          }
        ],
        ['having only undefined', () => ({ expected: [], value: [undefined] })]
      ])

      .then('should copy without holes and undefined', (_, { expected, value }) => {
        const values = toCustomPropertyValues('_:node', 'name', value);

        expect(values).toEqual(expected);
        expect(Object.keys(values)).toEqual(Object.keys(expected));
        expect(values).not.toBe(value);
      });
  },
  facility
);

scenario(
  'toCustomPropertyValues() with invalid values',
  bdd => {
    bdd
      .given('a value', () => {})

      .when.oneOf<unknown>([
        ['not an array', () => 'a'],
        ['having an object', () => ['a', {}]],
        ['having NaN', () => ['a', NaN]],
        ['having null', () => ['a', null]]
      ])

      .then('should throw', (_, value) =>
        expect(() => toCustomPropertyValues('_:node', 'name', value)).toThrow(
          'Value of "name" must be an array of boolean, number, string, or node reference'
        )
      );
  },
  facility
);
