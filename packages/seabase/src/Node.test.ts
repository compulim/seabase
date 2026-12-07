import { scenario } from '@testduet/given-when-then';
import { Symbol as UndoableSymbol } from '@compulim/undoability';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { addPart, assertValid, lock, Node, unlock } from './Node.ts';
import type { LockableSet } from './private/LockableSet.ts';

const facility = { afterEach, beforeEach, describe, it };

function captureError(fn: () => void): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }

  return undefined;
}

function createUnlockedNode(): Node {
  const node = new Node('_:node');

  unlock(node);

  return node;
}

scenario(
  'A new node',
  bdd => {
    bdd
      .given('a node', () => new Node('_:node'))

      .when('it is read', () => {})

      .then('should have "@id"', node => expect(node['@id']).toBe('_:node'))
      .and('should have "@type" of "Thing"', node => expect(Array.from(node['@type'])).toEqual(['Thing']))
      .and('should not have optional properties', node => {
        expect(node).not.toHaveProperty('identifier');
        expect(node).not.toHaveProperty('hasPart');
        expect(node).not.toHaveProperty('isPartOf');
        expect(node).not.toHaveProperty('temporal');
      })
      .and('should spread into a plain object with "@id" and "@type"', node =>
        expect(Object.keys({ ...node })).toEqual(['@id', '@type'])
      )
      .and('should throw when constructed with an invalid "@id"', () => expect(() => new Node('' as '_:')).toThrow());
  },
  facility
);

scenario(
  'A locked node',
  bdd => {
    bdd
      .given('a node', () => new Node('_:node'))

      .when('"@type" is set', node => captureError(() => (node['@type'] = new Set(['Person']))))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not modify', node => expect(Array.from(node['@type'])).toEqual(['Thing']))

      .when('"@type" is modified in-place', node => captureError(() => node['@type'].add('Person')))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not modify', node => expect(Array.from(node['@type'])).toEqual(['Thing']))

      .when('a custom property is set', node => captureError(() => (node['name'] = ['John Doe'])))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not have the property', node => expect(node).not.toHaveProperty('name'))

      .when('"temporal" is set', node => captureError(() => (node.temporal = new Date())))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not have "temporal"', node => expect(node).not.toHaveProperty('temporal'));
  },
  facility
);

scenario(
  'Reading optional Set properties on an unlocked node',
  bdd => {
    bdd
      .given('an unlocked node', () => createUnlockedNode())

      .when('"identifier" is modified in-place', node => node.identifier?.add('urn:example:1'))

      .then('should have "identifier"', node => expect(Array.from(node.identifier ?? [])).toEqual(['urn:example:1']))

      .when('"identifier" is emptied and the node is locked', node => {
        node.identifier?.clear();
        node.hasPart; // Reading an empty Set should not make it present.
        lock(node);
      })

      .then('should not have "identifier"', node => expect(node).not.toHaveProperty('identifier'))
      .and('should not have "hasPart"', node => expect(node).not.toHaveProperty('hasPart'))
      .and('should spread into a plain object with "@id" and "@type"', node =>
        expect(Object.keys({ ...node })).toEqual(['@id', '@type'])
      );
  },
  facility
);

scenario(
  'Setting "@id"',
  bdd => {
    bdd
      .given('an unlocked node', () => createUnlockedNode())

      .when('"@id" is set', node => captureError(() => ((node as { '@id': string })['@id'] = '_:other')))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not modify', node => expect(node['@id']).toBe('_:node'));
  },
  facility
);

scenario(
  'Replacing "@type" with a Set',
  bdd => {
    bdd
      .given('an unlocked node with "@type" of "Thing" and "Person" checkpointed', () => {
        const node = createUnlockedNode();

        node['@type'] = new Set(['Thing', 'Person']);
        lock(node);
        node[UndoableSymbol.checkpoint]();
        unlock(node);

        return node;
      })

      .when('set to a Set with same values in different order', node => {
        node['@type'] = new Set(['Person', 'Thing']);

        return (node['@type'] as LockableSet<string>)[UndoableSymbol.checkpoint]();
      })

      .then('should not modify the set', (_, changed) => expect(changed).toBe(false))
      .and('should keep the order', node => expect(Array.from(node['@type'])).toEqual(['Thing', 'Person']))

      .when('set to a Set with some values replaced', node => {
        node['@type'] = new Set(['Person', 'Employee']);

        return (node['@type'] as LockableSet<string>)[UndoableSymbol.checkpoint]();
      })

      .then('should modify the set', (_, changed) => expect(changed).toBe(true))
      .and('should keep existing values in order and append new values', node =>
        expect(Array.from(node['@type'])).toEqual(['Person', 'Employee'])
      );
  },
  facility
);

scenario(
  'Replacing "@type" with other iterables',
  bdd => {
    bdd
      .given('an unlocked node with "@type" of "Thing" and "Person"', () => {
        const node = createUnlockedNode();

        node['@type'] = new Set(['Thing', 'Person']);

        return node;
      })

      .when('set to an array', node => {
        (node as { '@type': unknown })['@type'] = ['Person', 'Employee'];
      })

      .then('should replace values', node => expect(Array.from(node['@type'])).toEqual(['Person', 'Employee']))

      .when('set to an iterator over itself', node => {
        (node as { '@type': unknown })['@type'] = node['@type'].values();
      })

      .then('should not modify', node => expect(Array.from(node['@type'])).toEqual(['Person', 'Employee']))

      .when('set to a generator', node => {
        (node as { '@type': unknown })['@type'] = (function* () {
          yield 'Employee';
          yield 'Manager';
        })();
      })

      .then('should replace values', node => expect(Array.from(node['@type'])).toEqual(['Employee', 'Manager']))

      .when('set to the same set', node => {
        const set = node['@type'];

        node['@type'] = set;

        return set;
      })

      .then('should keep the same set', (node, set) => expect(node['@type']).toBe(set))

      .when('set to a non-iterable', node => captureError(() => ((node as { '@type': unknown })['@type'] = 123)))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))
      .and('should not modify', node => expect(Array.from(node['@type'])).toEqual(['Employee', 'Manager']))

      .when('set to a string', node => captureError(() => ((node as { '@type': unknown })['@type'] = 'Person')))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))

      .when('set to a Set with an invalid value', node =>
        captureError(() => ((node as { '@type': unknown })['@type'] = new Set([''])))
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError));
  },
  facility
);

scenario(
  'Replacing "@type" with an empty Set',
  bdd => {
    bdd
      .given('an unlocked node', () => createUnlockedNode())

      .when('set to an empty Set', node => {
        node['@type'] = new Set();

        return captureError(() => assertValid(node));
      })

      .then('should fail validation', (_, error) => expect(error).toBeInstanceOf(Error));
  },
  facility
);

scenario(
  'Replacing "identifier"',
  bdd => {
    bdd
      .given('an unlocked node with an identifier', () => {
        const node = createUnlockedNode();

        node.identifier = new Set(['urn:a', 'urn:b']);

        return node;
      })

      .when('set to a Set with some values replaced', node => {
        node.identifier = new Set(['urn:b', 'urn:c']);
      })

      .then('should replace values', node => expect(Array.from(node.identifier ?? [])).toEqual(['urn:b', 'urn:c']))

      .when('set to a Set containing "@id"', node => captureError(() => (node.identifier = new Set(['_:node']))))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))

      .when('set to undefined', node => {
        node.identifier = undefined;
        lock(node);
      })

      .then('should not have "identifier" when locked', node => expect(node).not.toHaveProperty('identifier'));
  },
  facility
);

scenario(
  '"hasPart"/"isPartOf" referencing the node itself',
  bdd => {
    bdd
      .given('an unlocked node with an identifier', () => {
        const node = createUnlockedNode();

        node.identifier = new Set(['urn:example:alias']);

        return node;
      })

      .when('"@id" is added to "hasPart"', node => captureError(() => node.hasPart?.add('_:node')))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not modify', node => expect(node.hasPart?.size).toBe(0))

      .when('"identifier" is added to "isPartOf"', node => captureError(() => node.isPartOf?.add('urn:example:alias')))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not modify', node => expect(node.isPartOf?.size).toBe(0))

      .when('"hasPart" is set to include "@id"', node =>
        captureError(() => (node.hasPart = new Set(['_:other', '_:node'])))
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not add "@id"', node => expect(node.hasPart?.has('_:node')).toBe(false))

      .when('a value of "hasPart" is added to "identifier"', node => {
        node.hasPart?.add('_:part');

        return captureError(() => node.identifier?.add('_:part'));
      })

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not modify "identifier"', node =>
        expect(Array.from(node.identifier ?? [])).toEqual(['urn:example:alias'])
      )

      .when('the value is deleted from "hasPart" first, then added to "identifier"', node => {
        node.hasPart?.delete('_:part');
        node.identifier?.add('_:part');
      })

      .then('should move the value', node => {
        expect(node.hasPart?.has('_:part')).toBe(false);
        expect(node.identifier?.has('_:part')).toBe(true);
      });
  },
  facility
);

scenario(
  'Replacing "hasPart"',
  bdd => {
    bdd
      .given('a node with parts', () => {
        const node = new Node('_:node');

        addPart(node, 'hasPart', '_:a');
        addPart(node, 'hasPart', '_:b');
        unlock(node);

        return node;
      })

      .when('set to a Set with some values replaced', node => {
        node.hasPart = new Set(['_:b', '_:c']);

        return lock(node);
      })

      .then('should replace values', node => expect(Array.from(node.hasPart ?? [])).toEqual(['_:b', '_:c']))
      .and('should report changes', (_, { hasPart, isPartOf }) => {
        expect(Array.from(hasPart.added)).toEqual(['_:c']);
        expect(Array.from(hasPart.removed)).toEqual(['_:a']);
        expect(isPartOf.added.size).toBe(0);
        expect(isPartOf.removed.size).toBe(0);
      });
  },
  facility
);

scenario(
  'Replacing "hasPart" with the same values',
  bdd => {
    bdd
      .given('a node with parts', () => {
        const node = new Node('_:node');

        addPart(node, 'hasPart', '_:a');
        unlock(node);

        return node;
      })

      .when('set to a spread of itself', node => {
        node.hasPart = new Set(node.hasPart);

        return lock(node);
      })

      .then('should report no changes', (_, { hasPart }) => {
        expect(hasPart.added.size).toBe(0);
        expect(hasPart.removed.size).toBe(0);
      });
  },
  facility
);

scenario(
  'Setting "temporal"',
  bdd => {
    bdd
      .given('an unlocked node', () => createUnlockedNode())

      .when('set to a date', node => {
        const date = new Date(1_000);

        node.temporal = date;

        return date;
      })

      .then('should have a copy of the date', (node, date) => {
        expect(node.temporal).not.toBe(date);
        expect(node.temporal?.getTime()).toBe(1_000);
      })
      .and('should be frozen', node => expect(() => node.temporal?.setTime(0)).toThrow())

      .when('set to an invalid date', node => captureError(() => (node.temporal = new Date(NaN))))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))

      .when('set to a non-date', node => captureError(() => ((node as { temporal: unknown }).temporal = 1_000)))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError));
  },
  facility
);

scenario(
  'Custom properties',
  bdd => {
    bdd
      .given('an unlocked node', () => createUnlockedNode())

      .when('a custom property is set', node => {
        node['name'] = ['John Doe'];
      })

      .then('should have the property', node => expect(node['name']).toEqual(['John Doe']))
      .and('should be enumerable', node => expect({ ...node }).toHaveProperty('name', ['John Doe']))

      .when('an invalid value is pushed', node => captureError(() => (node['name'] as unknown[]).push({})))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))

      .when('set to a non-array', node => captureError(() => (node['name'] = 'John Doe')))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))

      .when('deleted', node => {
        delete node['name'];
      })

      .then('should not have the property', node => expect(node).not.toHaveProperty('name'));
  },
  facility
);

scenario(
  'Checkpoint and restore',
  bdd => {
    bdd
      .given('a checkpointed node', () => {
        const node = createUnlockedNode();

        node['@type'] = new Set(['Person']);
        node.identifier = new Set(['urn:a']);
        node.temporal = new Date(1_000);
        node['name'] = ['John Doe'];
        lock(node);
        node[UndoableSymbol.checkpoint]();

        return node;
      })

      .when('modified and restored', node => {
        unlock(node);
        node['@type'] = new Set(['Employee']);
        node.identifier = new Set(['urn:b']);
        node.temporal = new Date(2_000);
        (node['name'] as string[]).push('Johnny');
        node['age'] = [30];
        addPart(node, 'hasPart', '_:a');
        lock(node);
        node[UndoableSymbol.restore]();
      })

      .then('should restore "@type"', node => expect(Array.from(node['@type'])).toEqual(['Person']))
      .and('should restore "identifier"', node => expect(Array.from(node.identifier ?? [])).toEqual(['urn:a']))
      .and('should restore "temporal"', node => expect(node.temporal?.getTime()).toBe(1_000))
      .and('should restore custom properties', node => {
        expect(node['name']).toEqual(['John Doe']);
        expect(node).not.toHaveProperty('age');
      })
      .and('should restore "hasPart"', node => expect(node).not.toHaveProperty('hasPart'))

      .when('restored while unlocked', node => {
        unlock(node);

        return captureError(() => node[UndoableSymbol.restore]());
      })

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error));
  },
  facility
);

scenario(
  'A failed bulk edit',
  bdd => {
    bdd
      .given('an unlocked node with "@type" of "Thing" and "Person"', () => {
        const node = createUnlockedNode();

        node['@type'] = new Set(['Thing', 'Person']);

        return node;
      })

      .when('a setter throws midway and the error is caught', node => {
        const error = captureError(() => ((node as { '@type': unknown })['@type'] = ['Employee', '']));

        lock(node);

        return { error, validationError: captureError(() => assertValid(node)) };
      })

      .then('should throw from the setter', (_, { error }) => expect(error).toBeInstanceOf(TypeError))
      .and('should be partially modified', node => expect(Array.from(node['@type'])).toEqual(['Employee']))
      .and('should fail validation with the error as cause', (_, { error, validationError }) => {
        expect(validationError).toBeInstanceOf(Error);
        expect((validationError as Error).cause).toBe(error);
      })

      .when('unlocked again', node => {
        unlock(node);
        node['@type'] = new Set(['Person']);
        lock(node);

        return captureError(() => assertValid(node));
      })

      .then('should pass validation', (_, error) => expect(error).toBeUndefined());
  },
  facility
);
