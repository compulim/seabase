import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import {
  add,
  checkpoint,
  create,
  delete as deleteValue,
  isJournaledSet,
  restore,
  type JournaledSet,
  type JournaledSetHooks
} from './JournaledSet.ts';
import { type NodeIdentifier } from './schema/NodeIdentifier.ts';

const facility = { afterEach, beforeEach, describe, it };

function captureError(fn: () => void): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }

  return undefined;
}

/** Creates hooks which log every call in order, `beforeWrite()` and `assertValue()` throw if `locked` or invalid. */
function createLoggingHooks() {
  const log: string[] = [];
  const state = { locked: false };

  const hooks = {
    assertValue: mock.fn((value: unknown) => {
      log.push(`assertValue:${String(value)}`);

      if (typeof value !== 'string' || !value.startsWith('_:')) {
        throw new TypeError('Value must be a blank node identifier');
      }
    }),
    beforeWrite: mock.fn((_set: JournaledSet<NodeIdentifier>) => {
      log.push('beforeWrite');

      if (state.locked) {
        throw new Error('Locked');
      }
    }),
    onAdd: mock.fn((set: JournaledSet<NodeIdentifier>, value: NodeIdentifier) =>
      log.push(`onAdd:${value}:${set.has(value)}`)
    ),
    onDelete: mock.fn((set: JournaledSet<NodeIdentifier>, value: NodeIdentifier) =>
      log.push(`onDelete:${value}:${set.has(value)}`)
    )
  } satisfies JournaledSetHooks<NodeIdentifier>;

  return { hooks, log, state };
}

scenario(
  'JournaledSet is a Set',
  bdd => {
    bdd
      .given('a set', () => create(['_:a', '_:b']))

      .when('it is read', () => {})

      .then('should be instance of Set', set => expect(set).toBeInstanceOf(Set))
      .and('should be a trusted set', set => expect(isJournaledSet(set)).toBe(true))
      .and('should not consider a plain Set as trusted', () => expect(isJournaledSet(new Set())).toBe(false))
      .and('should be spread-cloned into a plain Set', set => {
        const clone = new Set(set);

        expect(isJournaledSet(clone)).toBe(false);
        expect(Array.from(clone)).toEqual(['_:a', '_:b']);
      })
      .and('should work with native Set methods', set =>
        expect(Array.from(set.union(new Set<NodeIdentifier>(['_:c'])))).toEqual(['_:a', '_:b', '_:c'])
      )
      .and('should not be constructed by userland', set =>
        expect(() => new (set.constructor as new () => unknown)()).toThrow('Illegal constructor')
      );
  },
  facility
);

scenario(
  'JournaledSet without hooks',
  bdd => {
    bdd
      .given('a set', () => create<NodeIdentifier>(['_:a']))

      .when('modified by userland', set => {
        set.add('_:b');
        set.delete('_:a');
      })

      .then('should be modified', set => expect(Array.from(set)).toEqual(['_:b']))

      .when('cleared', set => set.clear())

      .then('should be empty', set => expect(set.size).toBe(0));
  },
  facility
);

scenario(
  'JournaledSet hooks when modified by userland',
  bdd => {
    bdd
      .given('a set with hooks', () => {
        const { hooks, log, state } = createLoggingHooks();

        return { hooks, log, set: create<NodeIdentifier>(['_:a'], hooks), state };
      })

      .when('add() is called with a new value', ({ log, set }) => {
        log.length = 0;

        return set.add('_:b');
      })

      .then('should return the set', ({ set }, result) => expect(result).toBe(set))
      .and('should call beforeWrite(), assertValue(), then onAdd() after the value is added', ({ log }) =>
        expect(log).toEqual(['beforeWrite', 'assertValue:_:b', 'onAdd:_:b:true'])
      )
      .and('should pass the set to beforeWrite()', ({ hooks, set }) =>
        expect(hooks.beforeWrite.mock.calls[0]?.arguments).toEqual([set])
      )
      .and('should pass the set and the value to onAdd()', ({ hooks, set }) =>
        expect(hooks.onAdd.mock.calls[0]?.arguments).toEqual([set, '_:b'])
      )

      .when('add() is called with an existing value', ({ log, set }) => {
        log.length = 0;

        set.add('_:a');
      })

      .then('should call beforeWrite() and assertValue() but not onAdd()', ({ log }) =>
        expect(log).toEqual(['beforeWrite', 'assertValue:_:a'])
      )

      .when('delete() is called with an existing value', ({ log, set }) => {
        log.length = 0;

        return set.delete('_:a');
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should call beforeWrite(), then onDelete() after the value is deleted', ({ log }) =>
        expect(log).toEqual(['beforeWrite', 'onDelete:_:a:false'])
      )

      .when('delete() is called with a missing value', ({ log, set }) => {
        log.length = 0;

        return set.delete('_:z');
      })

      .then('should return false', (_, result) => expect(result).toBe(false))
      .and('should call beforeWrite() only', ({ log }) => expect(log).toEqual(['beforeWrite']))

      .when('clear() is called', ({ log, set }) => {
        set.add('_:c');
        log.length = 0;

        set.clear();
      })

      .then('should be empty', ({ set }) => expect(set.size).toBe(0))
      .and('should call beforeWrite() once, then onDelete() for every value', ({ log }) =>
        expect(log).toEqual(['beforeWrite', 'onDelete:_:b:false', 'onDelete:_:c:false'])
      );
  },
  facility
);

scenario(
  'JournaledSet add() with invalid value',
  bdd => {
    bdd
      .given('a set with hooks', () => {
        const { hooks, log } = createLoggingHooks();

        return { hooks, log, set: create<NodeIdentifier>(undefined, hooks) };
      })

      .when('add() is called with an invalid value', ({ set }) =>
        captureError(() => set.add('invalid' as NodeIdentifier))
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))
      .and('should not add', ({ set }) => expect(set.size).toBe(0))
      .and('should not call onAdd()', ({ hooks }) => expect(hooks.onAdd.mock.callCount()).toBe(0))
      .and('should have no changes to restore', ({ set }) => {
        restore(set);

        expect(set.size).toBe(0);
      });
  },
  facility
);

scenario(
  'JournaledSet with beforeWrite() throwing',
  bdd => {
    bdd
      .given('a locked set', () => {
        const { hooks, log, state } = createLoggingHooks();

        state.locked = true;

        return { hooks, log, set: create<NodeIdentifier>(['_:a'], hooks) };
      })

      .when('add() is called', ({ set }) => captureError(() => set.add('_:b')))

      .then('should throw', (_, error) => expect(error).toHaveProperty('message', 'Locked'))
      .and('should not validate', ({ hooks }) => expect(hooks.assertValue.mock.callCount()).toBe(0))
      .and('should not add', ({ set }) => expect(Array.from(set)).toEqual(['_:a']))

      .when('delete() is called', ({ set }) => captureError(() => set.delete('_:a')))

      .then('should throw', (_, error) => expect(error).toHaveProperty('message', 'Locked'))
      .and('should not delete', ({ set }) => expect(Array.from(set)).toEqual(['_:a']))

      .when('clear() is called', ({ set }) => captureError(() => set.clear()))

      .then('should throw', (_, error) => expect(error).toHaveProperty('message', 'Locked'))
      .and('should not clear', ({ set }) => expect(Array.from(set)).toEqual(['_:a']))
      .and('should never call onAdd() or onDelete()', ({ hooks }) => {
        expect(hooks.onAdd.mock.callCount()).toBe(0);
        expect(hooks.onDelete.mock.callCount()).toBe(0);
      });
  },
  facility
);

scenario(
  'JournaledSet modified by internal functions',
  bdd => {
    bdd
      .given('a locked set with hooks', () => {
        const { hooks, log, state } = createLoggingHooks();

        state.locked = true;

        return { log, set: create<NodeIdentifier>(['_:a'], hooks) };
      })

      .when('add() and delete() are called internally', ({ set }) => ({
        added: add(set, '_:b'),
        addedAgain: add(set, '_:b'),
        deleted: deleteValue(set, '_:a'),
        deletedAgain: deleteValue(set, '_:a')
      }))

      .then('should return whether the set is changed', (_, result) =>
        expect(result).toEqual({ added: true, addedAgain: false, deleted: true, deletedAgain: false })
      )
      .and('should modify the set', ({ set }) => expect(Array.from(set)).toEqual(['_:b']))
      .and('should not call any hooks', ({ log }) => expect(log).toEqual([]))
      .and('should be restorable', ({ set }) => {
        restore(set);

        expect(Array.from(set)).toEqual(['_:a']);
      });
  },
  facility
);

scenario(
  'JournaledSet initial values',
  bdd => {
    bdd
      .given('a set created with values', () => {
        const { hooks, log } = createLoggingHooks();

        return { log, set: create<NodeIdentifier>(['_:a', '_:b'], hooks) };
      })

      .when('restored', ({ set }) => restore(set))

      .then('should not consider initial values as changes', ({ set }) =>
        expect(Array.from(set)).toEqual(['_:a', '_:b'])
      )
      .and('should not call any hooks on creation', ({ log }) => expect(log).toEqual([]));
  },
  facility
);

scenario(
  'JournaledSet restore after userland changes',
  bdd => {
    bdd
      .given('a set', () => create<NodeIdentifier>(['_:a', '_:b']))

      .when('modified by userland and restored', set => {
        set.add('_:c');
        set.add('_:d');
        set.delete('_:d');
        set.delete('_:a');
        set.add('_:a');
        set.delete('_:b');

        restore(set);
      })

      .then('should have original values', set => expect(Array.from(set).sort()).toEqual(['_:a', '_:b']))

      .when('cleared and restored', set => {
        set.add('_:c');
        set.clear();

        restore(set);
      })

      .then('should have original values', set => expect(Array.from(set).sort()).toEqual(['_:a', '_:b']));
  },
  facility
);

scenario(
  'JournaledSet checkpoint and restore',
  bdd => {
    bdd
      .given('a set', () => create(['_:a', '_:b']))

      .when('modified and restored', set => {
        add(set, '_:c');
        deleteValue(set, '_:a');
        restore(set);
      })

      .then('should have original values', set => expect(Array.from(set).sort()).toEqual(['_:a', '_:b']))

      .when('modified and checkpointed', set => {
        add(set, '_:c');
        deleteValue(set, '_:a');
        checkpoint(set);
      })

      .then('should have modified values', set => expect(Array.from(set).sort()).toEqual(['_:b', '_:c']))

      .when('restored after checkpoint', set => restore(set))

      .then('should keep checkpointed values', set => expect(Array.from(set).sort()).toEqual(['_:b', '_:c']));
  },
  facility
);
