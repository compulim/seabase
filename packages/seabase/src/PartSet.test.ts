import { Symbol as UndoableSymbol } from '@compulim/undoability';
import { expect } from 'expect';
import { describe, it } from 'node:test';
import { PartSet, recordChanges } from './PartSet.ts';
import { type NodeReference } from './schema/NodeReference.ts';

describe('PartSet', () => {
  it('should project identifiers into node references when iterated', () => {
    const set = new PartSet(['_:a', '_:b']);

    expect(set.size).toBe(2);
    expect(Array.from(set)).toEqual([{ '@id': '_:a' }, { '@id': '_:b' }]);
    expect(Array.from(set.keys())).toEqual([{ '@id': '_:a' }, { '@id': '_:b' }]);
    expect(Array.from(set.entries())).toEqual([
      [{ '@id': '_:a' }, { '@id': '_:a' }],
      [{ '@id': '_:b' }, { '@id': '_:b' }]
    ]);

    const visited: NodeReference[] = [];

    set.forEach(value => visited.push(value));

    expect(visited).toEqual([{ '@id': '_:a' }, { '@id': '_:b' }]);
  });

  it('should compare by "@id"', () => {
    const set = new PartSet(['_:a']);

    expect(set.has({ '@id': '_:a' })).toBe(true);
    expect(set.add({ '@id': '_:a' }).size).toBe(1);
    expect(set.delete({ '@id': '_:a' })).toBe(true);
    expect(set.size).toBe(0);
    expect(set.delete({ '@id': '_:a' })).toBe(false);
  });

  it('should throw when adding a non-node reference', () => {
    const set = new PartSet();

    expect(() => set.add(undefined as unknown as NodeReference)).toThrow();
    expect(() => set.add({ '@id': '_:a', name: 'A' } as unknown as NodeReference)).toThrow();
    expect(() => set.add({ '@id': 'not-an-identifier' } as unknown as NodeReference)).toThrow();
    expect(set.size).toBe(0);
  });

  it('should return false for has()/delete() with non-objects', () => {
    const set = new PartSet(['_:a']);

    expect(set.has(undefined as unknown as NodeReference)).toBe(false);
    expect(set.delete(null as unknown as NodeReference)).toBe(false);
    expect(set.size).toBe(1);
  });

  it('should be copied by spreading or new Set()', () => {
    const set = new PartSet(['_:a', '_:b']);

    expect(new Set(set).size).toBe(2);
    expect([...set]).toEqual([{ '@id': '_:a' }, { '@id': '_:b' }]);
  });

  it('should support set methods', () => {
    const set = new PartSet(['_:a', '_:b']);

    expect(Array.from(set.difference(new PartSet(['_:b'])))).toEqual([{ '@id': '_:a' }]);
    expect(Array.from(set.difference(new Set([{ '@id': '_:b' }])))).toEqual([{ '@id': '_:a' }]);
    expect(Array.from(set.intersection(new Set([{ '@id': '_:b' }, { '@id': '_:c' }])))).toEqual([{ '@id': '_:b' }]);
    expect(Array.from(set.union(new Set([{ '@id': '_:c' }])))).toEqual([
      { '@id': '_:a' },
      { '@id': '_:b' },
      { '@id': '_:c' }
    ]);
    expect(set.union(new PartSet(['_:c']))).toBeInstanceOf(PartSet);
    expect(() => set.union(new Set([{ '@id': '_:c', name: 'C' }]))).toThrow();
    expect(set.isSupersetOf(new PartSet(['_:a']))).toBe(true);
    expect(set.isSubsetOf(new Set([{ '@id': '_:a' }, { '@id': '_:b' }]))).toBe(true);
    expect(set.isDisjointFrom(new Set([{ '@id': '_:c' }]))).toBe(true);
  });

  it('should restore to checkpoint', () => {
    const set = new PartSet(['_:a']);
    set[UndoableSymbol.checkpoint]();

    set.add({ '@id': '_:b' });
    set.delete({ '@id': '_:a' });
    set[UndoableSymbol.restore]();

    expect(Array.from(set)).toEqual([{ '@id': '_:a' }]);
  });

  it('should track net changes', () => {
    const set = new PartSet(['_:a', '_:b']);
    const stop = recordChanges(set);

    set.add({ '@id': '_:c' });
    set.delete({ '@id': '_:c' });
    set.delete({ '@id': '_:a' });
    set.add({ '@id': '_:a' });
    set.delete({ '@id': '_:b' });
    set.add({ '@id': '_:d' });

    const changes = stop();

    expect(Array.from(changes.added)).toEqual(['_:d']);
    expect(Array.from(changes.deleted)).toEqual(['_:b']);

    set.add({ '@id': '_:e' });

    expect(changes.added.has('_:e')).toBe(false);
  });

  it('should throw if the set is already recording', () => {
    const set = new PartSet();

    recordChanges(set);

    expect(() => recordChanges(set)).toThrow('Changes of the set are already being recorded');
  });

  it('should throw if stop() is called twice', () => {
    const set = new PartSet();
    const stop = recordChanges(set);

    stop();

    expect(() => stop()).toThrow('Recording of changes has already stopped');
  });

  it('should not stop a newer recording session with a stale stop()', () => {
    const set = new PartSet();
    const staleStop = recordChanges(set);

    staleStop();

    const stop = recordChanges(set);

    expect(() => staleStop()).toThrow('Recording of changes has already stopped');

    set.add({ '@id': '_:a' });

    expect(Array.from(stop().added)).toEqual(['_:a']);
  });
});
