import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { forEachArrayElement } from './forEachArrayElement.ts';

const facility = { afterEach, beforeEach, describe, it };

function collect(array: ArrayLike<unknown>): [number, unknown][] {
  const entries: [number, unknown][] = [];

  forEachArrayElement(array, (value, index) => entries.push([index, value]));

  return entries;
}

scenario(
  'forEachArrayElement() with inherited elements',
  bdd => {
    bdd
      .given('an array of "a" and "b"', () => ['a', 'b'])

      .when.oneOf<readonly [number, unknown][]>([
        [
          'inheriting an element before many holes',
          array => {
            array.length = 3_000;
            Object.setPrototypeOf(array, Object.assign(Object.create(Array.prototype), { 5: 'x' }));

            return [
              [0, 'a'],
              [1, 'b'],
              [5, 'x']
            ];
          }
        ],
        [
          'inheriting an element after many holes',
          array => {
            array.length = 3_000;
            Object.setPrototypeOf(array, Object.assign(Object.create(Array.prototype), { 2_000: 'x' }));

            return [
              [0, 'a'],
              [1, 'b'],
              [2_000, 'x']
            ];
          }
        ],
        [
          'inheriting elements from multiple prototypes, interleaved and shadowed by own elements',
          array => {
            const grandparent = Object.assign(Object.create(Array.prototype), { 2_500: 'z', 2_100: 'shadowed' });
            const parent = Object.assign(Object.create(grandparent), { 2_200: 'y', 2_000: 'x' });

            array.length = 3_000;
            array[2_100] = 'own';
            array[2_900] = 'last';
            Object.setPrototypeOf(array, parent);

            return [
              [0, 'a'],
              [1, 'b'],
              [2_000, 'x'],
              [2_100, 'own'],
              [2_200, 'y'],
              [2_500, 'z'],
              [2_900, 'last']
            ];
          }
        ],
        [
          'inheriting an element beyond length',
          array => {
            array.length = 3_000;
            Object.setPrototypeOf(array, Object.assign(Object.create(Array.prototype), { 5_000: 'x' }));

            return [
              [0, 'a'],
              [1, 'b']
            ];
          }
        ]
      ])

      .then(
        'should iterate inherited elements in ascending order of index, same as the "in" operator',
        (array, expected) => {
          expect(collect(array)).toEqual(expected);
          expect(collect(array)).toEqual(
            Array.from({ length: array.length }, (_, index) => index)
              .filter(index => index in array)
              .map(index => [index, array[index]])
          );
        }
      );
  },
  facility
);
