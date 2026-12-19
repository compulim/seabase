// Exceptions documented in README.md, "Limitations" section: for `OrderedMap`, the order is fixed lazily on the next
// iteration via the object. Native readers bypassing overridden methods may see a stale order until then.
// https://github.com/compulim/goodgraph/blob/main/packages/lastknowngood/README.md#limitations

import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { restore } from './checkpoint.ts';
import { OrderedMap } from './Map.ts';

const NodeTest = { afterEach, beforeEach, describe, it };

scenario(
  'Exception: native readers of OrderedMap may see a stale order after restore()',
  bdd => {
    bdd
      .given(
        'an ordered map of a = 1, b = 2, c = 3',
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
      .then('structuredClone() should see a stale order', map =>
        // Stale: a is at the end.
        assert.deepEqual(Array.from(structuredClone(map)), [
          ['b', 2],
          ['c', 3],
          ['a', 1]
        ])
      )
      .and('Map.prototype.keys.call() should see a stale order', map =>
        // Stale: a is at the end.
        assert.deepEqual(Array.from(Map.prototype.keys.call(map)), ['b', 'c', 'a'])
      )
      .when('the map is iterated via the object', map => Array.from(map))
      .then('structuredClone() should see the checkpointed order', map =>
        assert.deepEqual(Array.from(structuredClone(map)), [
          ['a', 1],
          ['b', 2],
          ['c', 3]
        ])
      )
      .and('Map.prototype.keys.call() should see the checkpointed order', map =>
        assert.deepEqual(Array.from(Map.prototype.keys.call(map)), ['a', 'b', 'c'])
      );
  },
  NodeTest
);
