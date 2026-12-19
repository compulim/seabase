import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { checkpoint, restore } from './checkpoint.ts';
import { OrderedSet, UnorderedSet } from './Set.ts';

const NodeTest = { afterEach, beforeEach, describe, it };

scenario(
  'Golden stories of UnorderedSet',
  bdd => {
    bdd
      .given('an empty set', () => new UnorderedSet<number>())
      .when('1 and 2 are added without checkpoint', set => {
        set.add(1);
        set.add(2);
      })
      .then('should read 1 and 2', set => {
        assert.equal(set.has(1), true);
        assert.equal(set.has(2), true);
        assert.deepEqual(Array.from(set), [1, 2]);
      })
      .when('checkpoint() is called', set => checkpoint(set))
      .then('should read 1 and 2', set => {
        assert.equal(set.has(1), true);
        assert.equal(set.has(2), true);
        assert.equal(set.has(3), false);
        assert.deepEqual(Array.from(set), [1, 2]);
      })
      .when('restore() is called without changes', set => restore(set))
      .then('should read 1 and 2', set => {
        assert.equal(set.has(1), true);
        assert.equal(set.has(2), true);
        assert.equal(set.has(3), false);
        assert.deepEqual(Array.from(set), [1, 2]);
      })
      .when('1 is deleted', set => set.delete(1))
      .then('should read 2 only', set => {
        assert.equal(set.has(1), false);
        assert.equal(set.has(2), true);
        assert.equal(set.has(3), false);
        assert.deepEqual(Array.from(set), [2]);
      })
      .when('3 is added', set => set.add(3))
      .then('should read 2 and 3', set => {
        assert.equal(set.has(1), false);
        assert.equal(set.has(2), true);
        assert.equal(set.has(3), true);
        assert.deepEqual(Array.from(set), [2, 3]);
      })
      .when('restore() is called', set => restore(set))
      .then('should revert back to the last checkpoint', set => {
        assert.equal(set.has(1), true);
        assert.equal(set.has(2), true);
        assert.equal(set.has(3), false);
        assert.deepEqual(Array.from(set), [2, 1]); // We ignore order, [2, 1] is good.
      })
      .when('add(4) is called', set => set.add(4))
      .then('should append 4', set => {
        assert.equal(set.has(1), true);
        assert.equal(set.has(2), true);
        assert.equal(set.has(3), false);
        assert.equal(set.has(4), true);
        assert.deepEqual(Array.from(set), [2, 1, 4]); // We ignore order, [2, 1, 4] is good.
      });

    bdd
      .given('a set of 1 after checkpoint', () => {
        const set = new UnorderedSet<number>();

        set.add(1);
        checkpoint(set);

        return set;
      })
      .when('2 is added, checkpoint, 3 is added, then restore() is called', set => {
        set.add(2);
        checkpoint(set);
        set.add(3);
        restore(set);
      })
      .then('should only keep the last checkpoint', set => {
        assert.equal(set.has(1), true);
        assert.equal(set.has(2), true);
        assert.equal(set.has(3), false);
      })
      .when('restore() is called again', set => restore(set))
      .then('should be no-op', set => {
        assert.equal(set.has(1), true);
        assert.equal(set.has(2), true);
        assert.equal(set.has(3), false);
      });
  },
  NodeTest
);

scenario(
  'Golden stories of OrderedSet',
  bdd => {
    bdd
      .given('a set of 1, 2, 3 after checkpoint', () => {
        const set = new OrderedSet([1, 2, 3]);

        checkpoint(set);

        return set;
      })
      .when('1 is deleted, then re-added, 4 is added', set => {
        set.delete(1);
        set.add(1);
        set.add(4);
      })
      .then('should iterate as a native set', set => assert.deepEqual(Array.from(set), [2, 3, 1, 4]))
      .when('restore() is called', set => restore(set))
      .then('should restore the iteration order', set => assert.deepEqual(Array.from(set), [1, 2, 3]))
      .and('should be an instance of Set', set => assert.ok(set instanceof Set));
  },
  NodeTest
);
