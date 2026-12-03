import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { Committable } from './Committable.ts';

scenario(
  'Golden stories',
  bdd => {
    type MyCommittable = Committable & { value: number | undefined };

    bdd
      .given('a committable', () => new Committable() as MyCommittable)
      .when('read property "value"', committable => committable.value)
      .then('should return `undefined`', (_, outcome) => assert.equal(outcome, undefined))
      .when('draft "value" without commit', committable => {
        const draft = committable.draft();

        draft.value = 123;

        return draft;
      })
      .then('committed should return `undefined`', committable => {
        assert.equal(committable.value, undefined);
      })
      .and('draft should return `123`', (_, draft) => {
        assert.equal(draft.value, 123);
      })
      .when('committed', (_, draft) => {
        const commitReturnValue = draft.commit();

        return { commitReturnValue, draft };
      })
      .then('committed should return `123`', committable => {
        assert.equal(committable.value, 123);
      })
      .and('commit() should return committable', (committable, outcome) => {
        assert.equal(committable, outcome.commitReturnValue);
      })
      .when('accessing draft', (_, outcome) => {
        try {
          outcome.draft.commit();
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should have thrown', (_, error) => assert(error instanceof TypeError));

    bdd
      .given('a committable and its draft with value 123', () => {
        const committable = new Committable() as MyCommittable;
        const draft = committable.draft();

        draft.value = 123;

        return { draft, committable };
      })
      .when('rollback', ({ draft }) => draft.rollback())
      .then('should return committable', ({ committable }, outcome) => assert.equal(outcome, committable))
      .when('accessing draft', ({ draft }) => {
        try {
          draft.commit();
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should have thrown', (_, error) => assert(error instanceof TypeError));

    bdd
      .given('a committable', () => new Committable())
      .when.oneOf([
        ['getting "commit" property', committable => committable.commit],
        ['getting "rollback" property', committable => committable.rollback]
      ])
      .then('should return `undefined`', (_, outcome) => assert.equal(outcome, undefined))
      .when.oneOf([
        [
          'setting "commit" property',
          committable => {
            try {
              // @ts-expect-error commit is not available on the committable.
              committable.commit = {};
            } catch (error) {
              return error;
            }

            return undefined;
          }
        ],
        [
          'setting "rollback" property',
          committable => {
            try {
              // @ts-expect-error rollback is not available on the committable.
              committable.rollback = {};
            } catch (error) {
              return error;
            }

            return undefined;
          }
        ]
      ])
      .then('should have thrown', (_, error) => assert(error instanceof TypeError));

    bdd
      .given('a draft', () => new Committable().draft())
      .when('getting "draft" property', draft => draft.draft)
      .then('should return `undefined`', (_, outcome) => assert.equal(outcome, undefined))
      .when('setting "draft" property', draft => {
        try {
          // @ts-expect-error draft is not available on the draft.
          draft.draft = {};
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should have thrown', (_, error) => assert(error instanceof TypeError));

    bdd
      .given('a populated committable', () => {
        const toJSON = () => ({
          boolean: true,
          number: 123,
          string: 'Hello, World!'
        });
        const toJSONMock = mock.fn(toJSON);

        const committable = new Committable({ toJSON: toJSONMock as typeof toJSON });

        return { toJSONMock, committable };
      })
      .when('JSON.stringify() is called', ({ committable }) => JSON.stringify(committable))
      .then('should have called toJSON()', ({ toJSONMock }) => assert.equal(toJSONMock.mock.callCount(), 1))
      .and('should serialize', (_, outcome) =>
        assert.equal(outcome, '{"boolean":true,"number":123,"string":"Hello, World!"}')
      );
  },
  { afterEach, beforeEach, describe, it }
);
