import { scenario } from '@testduet/given-when-then';
import assert from 'node:assert';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { LastKnownGoodArray } from './Array.ts';
import { checkpoint, hasChanges, isLocked, lock, restore, unlock, type CheckpointTarget } from './checkpoint.ts';
import { OrderedMap, StrictOrderedMap, UnorderedMap } from './Map.ts';
import { OrderedSet, StrictOrderedSet, UnorderedSet } from './Set.ts';

const NodeTest = { afterEach, beforeEach, describe, it };

const variants: readonly (readonly [string, () => CheckpointTarget, (target: never) => void])[] = [
  ['UnorderedSet', () => new UnorderedSet([1]), (set: Set<number>) => set.add(2)],
  ['OrderedSet', () => new OrderedSet([1]), (set: Set<number>) => set.add(2)],
  ['StrictOrderedSet', () => new StrictOrderedSet([1]), (set: Set<number>) => set.add(2)],
  ['UnorderedMap', () => new UnorderedMap([['a', 1]]), (map: Map<string, number>) => map.set('b', 2)],
  ['OrderedMap', () => new OrderedMap([['a', 1]]), (map: Map<string, number>) => map.set('b', 2)],
  ['StrictOrderedMap', () => new StrictOrderedMap([['a', 1]]), (map: Map<string, number>) => map.set('b', 2)],
  ['Array', () => LastKnownGoodArray.of(1), (array: number[]) => array.push(2)]
];

for (const [name, create, change] of variants) {
  scenario(
    `hasChanges() and isLocked() of ${name}`,
    bdd => {
      bdd
        .given(`a new ${name}`, create)
        .when('it is read', () => {})
        .then('hasChanges() should return false', target => assert.equal(hasChanges(target), false))
        .and('isLocked() should return false', target => assert.equal(isLocked(target), false))
        .when('it is changed', target => change(target as never))
        .then('hasChanges() should return true', target => assert.equal(hasChanges(target), true))
        .when('checkpoint() is called', target => checkpoint(target))
        .then('hasChanges() should return false', target => assert.equal(hasChanges(target), false))
        .when('lock() is called', target => lock(target))
        .then('isLocked() should return true', target => assert.equal(isLocked(target), true))
        .and('hasChanges() should return false', target => assert.equal(hasChanges(target), false))
        .when('unlock() is called', target => unlock(target))
        .then('isLocked() should return false', target => assert.equal(isLocked(target), false));

      bdd
        .given(`a changed ${name}`, () => {
          const target = create();

          change(target as never);

          return target;
        })
        .when('restore() is called', target => restore(target))
        .then('hasChanges() should return false', target => assert.equal(hasChanges(target), false));
    },
    NodeTest
  );
}

scenario(
  'hasChanges() and isLocked() of other objects',
  bdd => {
    bdd
      .given('a native Map', () => new Map() as unknown as CheckpointTarget)
      .when('it is read', () => {})
      .then('hasChanges() should throw', map => assert.throws(() => hasChanges(map), TypeError))
      .and('isLocked() should throw', map => assert.throws(() => isLocked(map), TypeError));
  },
  NodeTest
);
