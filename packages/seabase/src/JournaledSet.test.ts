import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  add,
  checkpoint,
  create,
  delete as deleteValue,
  isJournaledSet,
  recordChanges,
  restore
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
  'JournaledSet modified by userland outside of recording',
  bdd => {
    bdd
      .given('a set', () => create(['_:a']))

      .when('add() is called', set => captureError(() => set.add('_:b')))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not add', set => expect(Array.from(set)).toEqual(['_:a']))

      .when('delete() is called', set => captureError(() => set.delete('_:a')))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not delete', set => expect(Array.from(set)).toEqual(['_:a']))

      .when('clear() is called', set => captureError(() => set.clear()))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not clear', set => expect(Array.from(set)).toEqual(['_:a']));
  },
  facility
);

scenario(
  'JournaledSet recording changes',
  bdd => {
    bdd
      .given('a set being recorded', () => {
        const set = create(['_:a', '_:b']);

        return { set, stop: recordChanges(set) };
      })

      .when('modified by userland', ({ set, stop }) => {
        set.add('_:c');
        set.add('_:d');
        set.delete('_:d');
        set.delete('_:a');
        set.add('_:a');
        set.delete('_:b');

        return stop();
      })

      .then('should return net changes', (_, { added, removed }) => {
        expect(Array.from(added)).toEqual(['_:c']);
        expect(Array.from(removed)).toEqual(['_:b']);
      })
      .and('should not be writable after stopped', ({ set }) => expect(() => set.add('_:e')).toThrow())
      .and('should throw when stopped twice', ({ stop }) => expect(() => stop()).toThrow());
  },
  facility
);

scenario(
  'JournaledSet recording without changes',
  bdd => {
    bdd
      .given('a set being recorded', () => {
        const set = create(['_:a']);

        return { set, stop: recordChanges(set) };
      })

      .when('started recording again', ({ set }) => captureError(() => recordChanges(set)))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))

      .when('stopped', ({ stop }) => stop())

      .then('should return no changes', (_, { added, removed }) => {
        expect(added.size).toBe(0);
        expect(removed.size).toBe(0);
      });
  },
  facility
);

scenario(
  'JournaledSet add() with invalid value',
  bdd => {
    bdd
      .given('a set with validator being recorded', () => {
        const set = create<NodeIdentifier>(undefined, value => {
          if (typeof value !== 'string' || !value.startsWith('_:')) {
            throw new TypeError('Value must be a blank node identifier');
          }
        });

        return { set, stop: recordChanges(set) };
      })

      .when('add() is called with an invalid value', ({ set }) =>
        captureError(() => set.add('invalid' as NodeIdentifier))
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))
      .and('should not add', ({ set }) => expect(set.size).toBe(0))
      .and('should record no changes', ({ stop }) => expect(stop().added.size).toBe(0));
  },
  facility
);

scenario(
  'JournaledSet clear() while recording',
  bdd => {
    bdd
      .given('a set being recorded', () => {
        const set = create(['_:a', '_:b']);

        return { set, stop: recordChanges(set) };
      })

      .when('cleared', ({ set, stop }) => {
        set.add('_:c');
        set.clear();

        return stop();
      })

      .then('should be empty', ({ set }) => expect(set.size).toBe(0))
      .and('should record removed', (_, { added, removed }) => {
        expect(added.size).toBe(0);
        expect(Array.from(removed)).toEqual(['_:a', '_:b']);
      })
      .and('should be restored', ({ set }) => {
        restore(set);

        expect(Array.from(set).sort()).toEqual(['_:a', '_:b']);
      });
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
