/// <reference types="node" />

// Regression tests: created in response to review comments or bugs found in self-review.

import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { restore } from './checkpoint.ts';
import { OrderedSet } from './Set.ts';

const NodeTest = { afterEach, beforeEach, describe, it };

/** Creates a set-like which records calls to `has()` and answers with `answer`. */
function createRecordingSetLike(answer: boolean): { calls: number[]; setLike: ReadonlySetLike<number> } {
  const calls: number[] = [];

  return {
    calls,
    setLike: {
      has(value: number) {
        calls.push(value);

        return answer;
      },
      keys: () => [][Symbol.iterator](),
      size: 2
    }
  };
}

scenario(
  'set predicates must call has() of the other set in checkpointed order after restore()',
  bdd => {
    bdd
      .given('an ordered set of 1, 2 with 1 deleted, then restore() is called', () => {
        const set = new OrderedSet([1, 2]);

        set.delete(1);
        restore(set);

        return set;
      })
      .when.oneOf<number[]>([
        [
          'isSubsetOf() is called with a set-like containing everything',
          set => {
            const { calls, setLike } = createRecordingSetLike(true);

            set.isSubsetOf(setLike);

            return calls;
          }
        ],
        [
          'isDisjointFrom() is called with a set-like containing nothing',
          set => {
            const { calls, setLike } = createRecordingSetLike(false);

            set.isDisjointFrom(setLike);

            return calls;
          }
        ]
      ])
      .then('should call has() in checkpointed order', (_, calls) => assert.deepEqual(calls, [1, 2]));
  },
  NodeTest
);
