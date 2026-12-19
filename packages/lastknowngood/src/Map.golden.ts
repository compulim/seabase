import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { checkpoint, restore } from './checkpoint.ts';
import { OrderedMap, UnorderedMap } from './Map.ts';

const NodeTest = { afterEach, beforeEach, describe, it };

scenario(
  'Golden stories of UnorderedMap',
  bdd => {
    bdd
      .given('a map of a = 1, b = 2 after checkpoint', () => {
        const map = new UnorderedMap<string, number>();

        map.set('a', 1);
        map.set('b', 2);
        checkpoint(map);

        return map;
      })
      .when('a is deleted, b is updated, and c is added', map => {
        map.delete('a');
        map.set('b', 20);
        map.set('c', 3);
      })
      .then('should read the changes', map =>
        assert.deepEqual(Array.from(map), [
          ['b', 20],
          ['c', 3]
        ])
      )
      .when('restore() is called', map => restore(map))
      .then('should revert back to the last checkpoint', map =>
        // We ignore order, [b, a] is good.
        assert.deepEqual(Array.from(map), [
          ['b', 2],
          ['a', 1]
        ])
      )
      .when('d is added', map => map.set('d', 4))
      .then('should append d', map =>
        // We ignore order, [b, a, d] is good.
        assert.deepEqual(Array.from(map), [
          ['b', 2],
          ['a', 1],
          ['d', 4]
        ])
      );
  },
  NodeTest
);

scenario(
  'Golden stories of OrderedMap',
  bdd => {
    bdd
      .given(
        'a map of a = 1, b = 2, c = 3',
        () =>
          new OrderedMap([
            ['a', 1],
            ['b', 2],
            ['c', 3]
          ])
      )
      .when('a is deleted, then restore() is called', map => {
        map.delete('a');
        restore(map);
      })
      .then('should restore the iteration order', map =>
        assert.deepEqual(Array.from(map), [
          ['a', 1],
          ['b', 2],
          ['c', 3]
        ])
      );
  },
  NodeTest
);
