import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { LastKnownGoodArray } from './Array.ts';
import { checkpoint, lock, restore, unlock } from './checkpoint.ts';
import { OrderedMap, StrictOrderedMap, UnorderedMap } from './Map.ts';
import { OrderedSet, StrictOrderedSet, UnorderedSet } from './Set.ts';

const NodeTest = { afterEach, beforeEach, describe, it };

const setVariants = [
  ['UnorderedSet', () => new UnorderedSet([1, 2])],
  ['OrderedSet', () => new OrderedSet([1, 2])],
  ['StrictOrderedSet', () => new StrictOrderedSet([1, 2])]
] as const;

const mapVariants = [
  ['UnorderedMap', () => new UnorderedMap([['a', 1]])],
  ['OrderedMap', () => new OrderedMap([['a', 1]])],
  ['StrictOrderedMap', () => new StrictOrderedMap([['a', 1]])]
] as const;

for (const [name, create] of setVariants) {
  scenario(
    `lock() and unlock() of ${name}`,
    bdd => {
      bdd
        .given(`a locked ${name} of 1, 2`, () => {
          const set = create();

          lock(set);

          return set;
        })
        .when('it is read', () => {})
        .then('add() should throw', set => assert.throws(() => set.add(3), TypeError))
        .and('add() of an existing value should throw', set => assert.throws(() => set.add(1), TypeError))
        .and('delete() should throw', set => assert.throws(() => set.delete(1), TypeError))
        .and('delete() of a missing value should throw', set => assert.throws(() => set.delete(3), TypeError))
        .and('clear() should throw', set => assert.throws(() => set.clear(), TypeError))
        .and('reads should work', set => {
          assert.equal(set.has(1), true);
          assert.equal(set.size, 2);
          assert.deepEqual(Array.from(set.values()), [1, 2]);
          assert.deepEqual(Array.from(set.union(new Set([3]))), [1, 2, 3]);
        })
        .and('should keep the values after failed modifications', set => {
          assert.throws(() => set.add(3), TypeError);
          assert.throws(() => set.clear(), TypeError);
          assert.deepEqual(Array.from(set), [1, 2]);
        });

      bdd
        .given(`a ${name} of 1, 2`, create)
        .when('1 is deleted', set => set.delete(1))
        .then('lock() should throw', set => assert.throws(() => lock(set), TypeError))
        .when('restore() is called, then lock() is called', set => {
          restore(set);
          lock(set);
        })
        .then('should read the checkpointed values', set =>
          // We ignore order, UnorderedSet restores 1 to the end.
          assert.deepEqual(new Set(set), new Set([1, 2]))
        )
        .when('unlock() is called, then 1 is deleted, then restore() is called', set => {
          unlock(set);
          set.delete(1);
          restore(set);
        })
        .then('should read the checkpointed values', set =>
          // We ignore order, UnorderedSet restores 1 to the end.
          assert.deepEqual(new Set(set), new Set([1, 2]))
        );

      bdd
        .given(`a ${name} of 1, 2`, create)
        .when('3 is added, then removed', set => {
          set.add(3);
          set.delete(3);
        })
        .then('lock() should throw because changes were made', set => assert.throws(() => lock(set), TypeError));
    },
    NodeTest
  );
}

for (const [name, create] of mapVariants) {
  scenario(
    `lock() and unlock() of ${name}`,
    bdd => {
      bdd
        .given(`a locked ${name} of a = 1`, () => {
          const map = create();

          lock(map);

          return map;
        })
        .when('it is read', () => {})
        .then('set() should throw', map => assert.throws(() => map.set('b', 2), TypeError))
        .and('set() with the same value should throw', map => assert.throws(() => map.set('a', 1), TypeError))
        .and('delete() should throw', map => assert.throws(() => map.delete('a'), TypeError))
        .and('clear() should throw', map => assert.throws(() => map.clear(), TypeError))
        .and('checkpoint() should throw', map => assert.throws(() => checkpoint(map), TypeError))
        .and('restore() should throw', map => assert.throws(() => restore(map), TypeError))
        .and('reads should work', map => {
          assert.equal(map.get('a'), 1);
          assert.deepEqual(Array.from(map), [['a', 1]]);
        });

      'getOrInsertComputed' in Map.prototype &&
        bdd
          .given(`a locked ${name} of a = 1`, () => {
            const map = create();

            lock(map);

            return map;
          })
          .when('it is read', () => {})
          .then('getOrInsert() of an existing key should throw', map =>
            assert.throws(() => map.getOrInsert('a', 2), TypeError)
          )
          .and('getOrInsertComputed() of an existing key should throw without calling the callback', map => {
            let called = false;

            assert.throws(
              () =>
                map.getOrInsertComputed('a', () => {
                  called = true;

                  return 2;
                }),
              TypeError
            );
            assert.equal(called, false);
          })
          .and('getOrInsert() of a missing key should throw', map =>
            assert.throws(() => map.getOrInsert('b', 2), TypeError)
          )
          .and('getOrInsertComputed() of a missing key should throw without calling the callback', map => {
            let called = false;

            assert.throws(
              () =>
                map.getOrInsertComputed('b', () => {
                  called = true;

                  return 2;
                }),
              TypeError
            );
            assert.equal(called, false);
          });
    },
    NodeTest
  );
}

scenario(
  'lock() and unlock() of Array',
  bdd => {
    bdd
      .given('a locked array of 1, 2', () => {
        const array = LastKnownGoodArray.from([1, 2]);

        lock(array);

        return array;
      })
      .when('it is read', () => {})
      .then('index assignment should throw', array =>
        assert.throws(() => {
          array[0] = 3;
        }, TypeError)
      )
      .and('setting length should throw', array =>
        assert.throws(() => {
          array.length = 0;
        }, TypeError)
      )
      .and('push() should throw', array => assert.throws(() => array.push(3), TypeError))
      .and('delete should throw', array => assert.throws(() => delete array[0], TypeError))
      .and('defineProperty() should throw', array =>
        assert.throws(() => Object.defineProperty(array, 0, { value: 3 }), TypeError)
      )
      .and('sort() should throw', array => assert.throws(() => array.sort((x, y) => y - x), TypeError))
      .and('checkpoint() should throw', array => assert.throws(() => checkpoint(array), TypeError))
      .and('restore() should throw', array => assert.throws(() => restore(array), TypeError))
      .and('reads should work', array => {
        assert.equal(array[0], 1);
        assert.equal(array.length, 2);
        assert.deepEqual(
          array.map(value => value * 10),
          [10, 20]
        );
      });

    bdd
      .given('an array of 1, 2', () => LastKnownGoodArray.from([1, 2]))
      .when('length is changed', array => {
        array.length = 1;
      })
      .then('lock() should throw', array => assert.throws(() => lock(array), TypeError))
      .when('checkpoint() is called, then lock() is called twice', array => {
        checkpoint(array);
        lock(array);
        lock(array);
      })
      .then('push() should throw', array => assert.throws(() => array.push(2), TypeError))
      .when('unlock() is called twice, then 3 is pushed', array => {
        unlock(array);
        unlock(array);
        array.push(3);
      })
      .then('should read 1, 3', array => assert.deepEqual([...array], [1, 3]));
  },
  NodeTest
);
