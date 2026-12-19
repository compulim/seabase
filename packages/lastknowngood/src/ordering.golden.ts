// Golden stories showing differences between `Unordered*`, `Ordered*`, and `StrictOrdered*`, documented in README.md,
// "Ordered vs. unordered" section.
// https://github.com/compulim/goodgraph/blob/main/packages/lastknowngood/README.md#ordered-vs-unordered

import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { checkpoint, restore } from './checkpoint.ts';
import { OrderedMap, StrictOrderedMap, UnorderedMap } from './Map.ts';
import { OrderedSet, StrictOrderedSet, UnorderedSet } from './Set.ts';

const NodeTest = { afterEach, beforeEach, describe, it };

scenario(
  'Golden stories of UnorderedSet vs. OrderedSet vs. StrictOrderedSet',
  bdd => {
    bdd
      .given('an UnorderedSet of 1, 2 after checkpoint', () => {
        const set = new UnorderedSet([1, 2]);

        checkpoint(set);

        return set;
      })
      .when('1 is deleted, then restore() is called', set => {
        set.delete(1);
        restore(set);
      })
      .then('structuredClone() should see 1 at the end', set =>
        assert.deepEqual(Array.from(structuredClone(set)), [2, 1])
      )
      .and('values() should see 1 at the end', set => assert.deepEqual(Array.from(set.values()), [2, 1]));

    bdd
      .given('an OrderedSet of 1, 2 after checkpoint', () => {
        const set = new OrderedSet([1, 2]);

        checkpoint(set);

        return set;
      })
      .when('1 is deleted, then restore() is called', set => {
        set.delete(1);
        restore(set);
      })
      .then('structuredClone() should see 1 at the end', set =>
        // Order is fixed lazily, structuredClone() does not call any overridden methods.
        assert.deepEqual(Array.from(structuredClone(set)), [2, 1])
      )
      .and('values() should see the checkpointed order', set => assert.deepEqual(Array.from(set.values()), [1, 2]));

    bdd
      .given('a StrictOrderedSet of 1, 2 after checkpoint', () => {
        const set = new StrictOrderedSet([1, 2]);

        checkpoint(set);

        return set;
      })
      .when('1 is deleted, then restore() is called', set => {
        set.delete(1);
        restore(set);
      })
      .then('structuredClone() should see the checkpointed order', set =>
        // Order is fixed eagerly on restore().
        assert.deepEqual(Array.from(structuredClone(set)), [1, 2])
      )
      .and('values() should see the checkpointed order', set => assert.deepEqual(Array.from(set.values()), [1, 2]))
      .and('should be an instance of OrderedSet', set => assert.ok(set instanceof OrderedSet));
  },
  NodeTest
);

scenario(
  'Golden stories of UnorderedMap vs. OrderedMap vs. StrictOrderedMap',
  bdd => {
    bdd
      .given('an UnorderedMap of a = 1, b = 2 after checkpoint', () => {
        const map = new UnorderedMap([
          ['a', 1],
          ['b', 2]
        ]);

        checkpoint(map);

        return map;
      })
      .when('a is deleted, then restore() is called', map => {
        map.delete('a');
        restore(map);
      })
      .then('structuredClone() should see a at the end', map =>
        assert.deepEqual(Array.from(structuredClone(map).keys()), ['b', 'a'])
      )
      .and('keys() should see a at the end', map => assert.deepEqual(Array.from(map.keys()), ['b', 'a']));

    bdd
      .given('an OrderedMap of a = 1, b = 2 after checkpoint', () => {
        const map = new OrderedMap([
          ['a', 1],
          ['b', 2]
        ]);

        checkpoint(map);

        return map;
      })
      .when('a is deleted, then restore() is called', map => {
        map.delete('a');
        restore(map);
      })
      .then('structuredClone() should see a at the end', map =>
        // Order is fixed lazily, structuredClone() does not call any overridden methods.
        assert.deepEqual(Array.from(structuredClone(map).keys()), ['b', 'a'])
      )
      .and('keys() should see the checkpointed order', map => assert.deepEqual(Array.from(map.keys()), ['a', 'b']));

    bdd
      .given('a StrictOrderedMap of a = 1, b = 2 after checkpoint', () => {
        const map = new StrictOrderedMap([
          ['a', 1],
          ['b', 2]
        ]);

        checkpoint(map);

        return map;
      })
      .when('a is deleted, then restore() is called', map => {
        map.delete('a');
        restore(map);
      })
      .then('structuredClone() should see the checkpointed order', map =>
        // Order is fixed eagerly on restore().
        assert.deepEqual(Array.from(structuredClone(map).keys()), ['a', 'b'])
      )
      .and('keys() should see the checkpointed order', map => assert.deepEqual(Array.from(map.keys()), ['a', 'b']))
      .and('should be an instance of OrderedMap', map => assert.ok(map instanceof OrderedMap));
  },
  NodeTest
);
