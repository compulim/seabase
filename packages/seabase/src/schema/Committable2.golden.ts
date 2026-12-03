import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { commit, createCommittable2, draft, rollback } from './Committable2.ts';

scenario(
  'Golden stories',
  bdd => {
    type MyValue = { value?: number | undefined };

    bdd
      .given('a committable', () => createCommittable2<MyValue>())
      .when('read property "value"', committable => committable.value)
      .then('should return `undefined`', (_, outcome) => assert.equal(outcome, undefined))
      .when('draft "value" without commit', committable => {
        const committableDraft = draft(committable);

        committableDraft.value = 123;

        return committableDraft;
      })
      .then('committed should return `undefined`', committable => {
        assert.equal(committable.value, undefined);
      })
      .and('draft should return `123`', (_, committableDraft) => {
        assert.equal(committableDraft.value, 123);
      })
      .when('committed', (_, committableDraft) => {
        const commitReturnValue = commit(committableDraft);

        return { commitReturnValue, committableDraft };
      })
      .then('committed should return `123`', committable => {
        assert.equal(committable.value, 123);
      })
      .and('commit() should return committable', (committable, outcome) => {
        assert.equal(committable, outcome.commitReturnValue);
      })
      .when('accessing draft', (_, outcome) => {
        try {
          commit(outcome.committableDraft);
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should have thrown', (_, error) => assert(error instanceof TypeError));

    bdd
      .given('a committable and its draft with value 123', () => {
        const committable = createCommittable2<MyValue>();
        const committableDraft = draft(committable);

        committableDraft.value = 123;

        return { committable, committableDraft };
      })
      .when('rollback', ({ committableDraft }) => rollback(committableDraft))
      .then('should return committable', ({ committable }, outcome) => assert.equal(outcome, committable))
      .and('committed should return `undefined`', ({ committable }) => assert.equal(committable.value, undefined))
      .when('accessing draft', ({ committableDraft }) => {
        try {
          commit(committableDraft);
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should have thrown', (_, error) => assert(error instanceof TypeError));

    bdd
      .given('a committable', () => createCommittable2<MyValue>({ value: 1 }))
      .when('setting "value" property on the committable', committable => {
        try {
          // @ts-expect-error committable is read-only.
          committable.value = 2;
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should have thrown', (_, error) => assert(error instanceof TypeError))
      .and('should not be modified', committable => assert.equal(committable.value, 1));

    bdd
      .given('a committable', () => createCommittable2<{ commit?: string; draft?: string; rollback?: string }>())
      .when('"commit", "draft", and "rollback" are set on the draft and committed', committable => {
        const committableDraft = draft(committable);

        committableDraft.commit = 'commit';
        committableDraft.draft = 'draft';
        committableDraft.rollback = 'rollback';

        return commit(committableDraft);
      })
      .then('should be ordinary properties', committable =>
        assert.deepEqual(JSON.parse(JSON.stringify(committable)), {
          commit: 'commit',
          draft: 'draft',
          rollback: 'rollback'
        })
      );

    bdd
      .given('a populated committable', () => {
        const toJSON = () => ({
          boolean: true,
          number: 123,
          string: 'Hello, World!'
        });
        const toJSONMock = mock.fn(toJSON);

        const committable = createCommittable2({ toJSON: toJSONMock as typeof toJSON });

        return { committable, toJSONMock };
      })
      .when('JSON.stringify() is called', ({ committable }) => JSON.stringify(committable))
      .then('should have called toJSON()', ({ toJSONMock }) => assert.equal(toJSONMock.mock.callCount(), 1))
      .and('should serialize', (_, outcome) =>
        assert.equal(outcome, '{"boolean":true,"number":123,"string":"Hello, World!"}')
      );
  },
  { afterEach, beforeEach, describe, it }
);
