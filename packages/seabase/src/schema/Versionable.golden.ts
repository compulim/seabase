import * as NodeTest from 'node:test';
import { scenario } from '@testduet/given-when-then';
import { Versionable } from './Versionable.ts';
import assert from 'node:assert';

scenario(
  'Golden stories',
  bdd => {
    type MyVersionable = Versionable & { value: number | undefined };

    bdd
      .given('a versionable', () => new Versionable() as MyVersionable)
      .when('read property "value"', versionable => versionable.value)
      .then('should return `undefined`', (_, outcome) => assert.equal(outcome, undefined))
      .when('draft "value" without commit', versionable => {
        const draft = versionable.draft();

        draft.value = 123;

        return draft;
      })
      .then('committed should return `undefined`', versionable => {
        assert.equal(versionable.value, undefined);
      })
      .and('draft should return `123`', (_, draft) => {
        assert.equal(draft.value, 123);
      })
      .when('committed', (_, draft) => {
        const commitReturnValue = draft.commit();

        return { commitReturnValue, draft };
      })
      .then('committed should return `123`', versionable => {
        assert.equal(versionable.value, 123);
      })
      .and('commit() should return versionable', (versionable, outcome) => {
        assert.equal(versionable, outcome.commitReturnValue);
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
      .given('a versionable and its draft with value 123', () => {
        const versionable = new Versionable() as MyVersionable;
        const draft = versionable.draft();

        draft.value = 123;

        return { draft, versionable };
      })
      .when('rollback', ({ draft }) => draft.rollback())
      .then('should return versionable', ({ versionable }, outcome) => assert.equal(outcome, versionable))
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
      .given('a versionable', () => new Versionable())
      .when.oneOf([
        [
          'setting "commit" property',
          versionable => {
            try {
              (versionable as any)['commit'] = {};
            } catch (error) {
              return error;
            }

            return undefined;
          }
        ],
        [
          'setting "rollback" property',
          versionable => {
            try {
              (versionable as any)['rollback'] = {};
            } catch (error) {
              return error;
            }

            return undefined;
          }
        ]
      ])
      .then('should have thrown', (_, error) => assert(error instanceof TypeError));

    bdd
      .given('a draft', () => new Versionable().draft())
      .when('setting "draft" property', draft => {
        try {
          (draft as any)['draft'] = {};
        } catch (error) {
          return error;
        }

        return undefined;
      })
      .then('should have thrown', (_, error) => assert(error instanceof TypeError));

    bdd
      .given('a populated versionable', () => {
        const toJSON = () => ({
          boolean: true,
          number: 123,
          string: 'Hello, World!'
        });
        const toJSONMock = NodeTest.mock.fn(toJSON);

        const versionable = new Versionable({ toJSON: toJSONMock as typeof toJSON });

        return { toJSONMock, versionable };
      })
      .when('JSON.stringify() is called', ({ versionable }) => JSON.stringify(versionable))
      .then('should have called toJSON()', ({ toJSONMock }) => assert.equal(toJSONMock.mock.callCount(), 1))
      .and('should serialize', (_, outcome) =>
        assert.equal(outcome, '{"boolean":true,"number":123,"string":"Hello, World!"}')
      );
  },
  NodeTest
);
