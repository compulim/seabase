// Exceptions documented in README.md, "Limitations" section:
// - for `OrderedSet`, the order is fixed lazily on the next iteration via the object. Native readers bypassing
//   overridden methods may see a stale order until then;
// - `restore()` could ruin live iterators: ordered sets are restored by reinserting entries, live iterators may revisit
//   them.
// https://github.com/compulim/goodgraph/blob/main/packages/lastknowngood/README.md#limitations

import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { restore } from './checkpoint.ts';
import { OrderedSet, StrictOrderedSet } from './Set.ts';

const NodeTest = { afterEach, beforeEach, describe, it };

scenario(
  'Exception: native readers of OrderedSet may see a stale order after restore()',
  bdd => {
    bdd
      .given('an ordered set of 1, 2, 3', () => new OrderedSet([1, 2, 3]))
      .when('1 is deleted, then restore() is called', set => {
        set.delete(1);
        restore(set);
      })
      // Stale: 1 is at the end.
      .then('structuredClone() should see a stale order', set =>
        assert.deepEqual(Array.from(structuredClone(set)), [2, 3, 1])
      )
      // Stale: 1 is at the end.
      .and('Set.prototype.values.call() should see a stale order', set =>
        assert.deepEqual(Array.from(Set.prototype.values.call(set)), [2, 3, 1])
      )
      .when('the set is iterated via the object', set => Array.from(set))
      .then('structuredClone() should see the checkpointed order', set =>
        assert.deepEqual(Array.from(structuredClone(set)), [1, 2, 3])
      )
      .and('Set.prototype.values.call() should see the checkpointed order', set =>
        assert.deepEqual(Array.from(Set.prototype.values.call(set)), [1, 2, 3])
      );
  },
  NodeTest
);

scenario(
  'Exception: restore() could ruin live iterators',
  bdd => {
    bdd
      .given('a strict ordered set of 1, 2', () => new StrictOrderedSet([1, 2]))
      .when('while iterating, 2 is deleted and restore() is called on every visit of 1', set => {
        const visited: number[] = [];

        for (const value of set) {
          visited.push(value);

          // Without this limit, the loop never terminates.
          if (visited.length >= 5) {
            break;
          }

          if (value === 1) {
            set.delete(2);
            restore(set);
          }
        }

        return visited;
      })
      // Ruined: 1 is reinserted by restore() and visited again, 2 is never reached.
      .then('should revisit 1 repeatedly', (_, visited) => assert.deepEqual(visited, [1, 1, 1, 1, 1]));
  },
  NodeTest
);
