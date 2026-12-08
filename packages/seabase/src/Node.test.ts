import { scenario } from '@testduet/given-when-then';
import { Symbol as UndoableSymbol } from '@compulim/undoability';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { addPart, Node, update, type NodeChanges } from './Node.ts';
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

type EditResult<T> = { changes?: NodeChanges | undefined; error?: unknown; result?: T | undefined };

/** Calls `update()` and captures its result, the error thrown by `update()`, and the value returned by `fn`. */
function edit<T>(node: Node, fn: () => T): EditResult<T> {
  let result: T | undefined;

  try {
    return { changes: update(node, () => void (result = fn())), result };
  } catch (error) {
    return { error, result };
  }
}

/** Calls `update()`, then restores the node to its last checkpoint. */
function editAndRestore<T>(node: Node, fn: () => T): EditResult<T> {
  const result = edit(node, fn);

  node[UndoableSymbol.restore]();

  return result;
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
      .given('a node', () => new Node('_:node'))

      .when('"identifier" is read', node => edit(node, () => node.identifier))

      .then('should return undefined', (_, { result }) => expect(result).toBeUndefined())
      .and('should not have "identifier"', node => expect(node).not.toHaveProperty('identifier'))

      .when('"identifier" is assigned an empty Set and then modified in-place', node =>
        edit(node, () => {
          node.identifier ??= new Set();
          node.identifier.add('urn:example:1');
        })
      )

      .then('should have "identifier"', node => expect(Array.from(node.identifier ?? [])).toEqual(['urn:example:1']))

      .when('"identifier" is emptied', node =>
        edit(node, () => {
          node.identifier?.clear();
          node.hasPart; // Reading an empty Set should not make it present.
        })
      )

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
      .given('a node', () => new Node('_:node'))

      .when('"@id" is set', node =>
        edit(node, () => captureError(() => ((node as { '@id': string })['@id'] = '_:other')))
      )

      .then('should throw', (_, { result }) => expect(result).toBeInstanceOf(Error))
      .and('should not modify', node => expect(node['@id']).toBe('_:node'));
  },
  facility
);

scenario(
  'Replacing "@type" with a Set',
  bdd => {
    bdd
      .given('a node with "@type" of "Thing" and "Person" checkpointed', () => {
        const node = new Node('_:node');

        update(node, () => (node['@type'] = new Set(['Thing', 'Person'])));
        node[UndoableSymbol.checkpoint]();

        return node;
      })

      .when('set to a Set with same values in different order', node => {
        update(node, () => (node['@type'] = new Set(['Person', 'Thing'])));

        return (node['@type'] as LockableSet<string>)[UndoableSymbol.checkpoint]();
      })

      .then('should not modify the set', (_, changed) => expect(changed).toBe(false))
      .and('should keep the order', node => expect(Array.from(node['@type'])).toEqual(['Thing', 'Person']))

      .when('set to a Set with some values replaced', node => {
        update(node, () => (node['@type'] = new Set(['Person', 'Employee'])));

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
      .given('a node with "@type" of "Thing" and "Person"', () => {
        const node = new Node('_:node');

        update(node, () => (node['@type'] = new Set(['Thing', 'Person'])));

        return node;
      })

      .when('set to an array', node => {
        update(node, () => ((node as { '@type': unknown })['@type'] = ['Person', 'Employee']));
      })

      .then('should replace values', node => expect(Array.from(node['@type'])).toEqual(['Person', 'Employee']))

      .when('set to an iterator over itself', node => {
        update(node, () => ((node as { '@type': unknown })['@type'] = node['@type'].values()));
      })

      .then('should not modify', node => expect(Array.from(node['@type'])).toEqual(['Person', 'Employee']))

      .when('set to a generator', node => {
        update(
          node,
          () =>
            ((node as { '@type': unknown })['@type'] = (function* () {
              yield 'Employee';
              yield 'Manager';
            })())
        );
      })

      .then('should replace values', node => expect(Array.from(node['@type'])).toEqual(['Employee', 'Manager']))

      .when('set to the same set', node => {
        const set = node['@type'];

        update(node, () => (node['@type'] = set));

        return set;
      })

      .then('should keep the same set', (node, set) => expect(node['@type']).toBe(set))

      .when('set to a non-iterable', node =>
        edit(node, () => captureError(() => ((node as { '@type': unknown })['@type'] = 123)))
      )

      .then('should throw', (_, { result }) => expect(result).toBeInstanceOf(TypeError))
      .and('should not modify', node => expect(Array.from(node['@type'])).toEqual(['Employee', 'Manager']))

      .when('set to a string', node =>
        edit(node, () => captureError(() => ((node as { '@type': unknown })['@type'] = 'Person')))
      )

      .then('should throw', (_, { result }) => expect(result).toBeInstanceOf(TypeError))

      .when('set to a Set with an invalid value', node =>
        edit(node, () => captureError(() => ((node as { '@type': unknown })['@type'] = new Set(['']))))
      )

      .then('should throw', (_, { result }) => expect(result).toBeInstanceOf(TypeError));
  },
  facility
);

scenario(
  'Replacing "@type" with an empty Set',
  bdd => {
    bdd
      .given('a node', () => new Node('_:node'))

      .when('set to an empty Set', node => edit(node, () => (node['@type'] = new Set())))

      .then('should throw', (_, { error }) => expect(error).toBeInstanceOf(Error))
      .and('should be locked', node => expect(() => (node['@type'] = new Set(['Thing']))).toThrow());
  },
  facility
);

scenario(
  'Replacing "identifier"',
  bdd => {
    bdd
      .given('a node with an identifier', () => {
        const node = new Node('_:node');

        update(node, () => (node.identifier = new Set(['urn:a', 'urn:b'])));

        return node;
      })

      .when('set to a Set with some values replaced', node => {
        update(node, () => (node.identifier = new Set(['urn:b', 'urn:c'])));
      })

      .then('should replace values', node => expect(Array.from(node.identifier ?? [])).toEqual(['urn:b', 'urn:c']))

      .when('set to a Set containing "@id"', node =>
        edit(node, () => captureError(() => (node.identifier = new Set(['_:node']))))
      )

      .then('should throw', (_, { result }) => expect(result).toBeInstanceOf(Error))
      .and('should not modify', node => expect(Array.from(node.identifier ?? [])).toEqual(['urn:b', 'urn:c']))
      .and('should consider the error handled', (_, { error }) => expect(error).toBeUndefined())

      .when('set to undefined', node => {
        update(node, () => (node.identifier = undefined));
      })

      .then('should not have "identifier"', node => expect(node).not.toHaveProperty('identifier'));
  },
  facility
);

scenario(
  '"hasPart"/"isPartOf" referencing the node itself',
  bdd => {
    bdd
      .given('a node with an identifier', () => {
        const node = new Node('_:node');

        update(node, () => (node.identifier = new Set(['urn:example:alias'])));

        return node;
      })

      .when('"@id" is added to "hasPart"', node =>
        edit(node, () => {
          node.hasPart ??= new Set();

          return captureError(() => node.hasPart?.add('_:node'));
        })
      )

      .then('should throw', (_, { result }) => expect(result).toBeInstanceOf(Error))
      .and('should not modify', node => expect(node).not.toHaveProperty('hasPart'))

      .when('"identifier" is added to "isPartOf"', node =>
        edit(node, () => {
          node.isPartOf ??= new Set();

          return captureError(() => node.isPartOf?.add('urn:example:alias'));
        })
      )

      .then('should throw', (_, { result }) => expect(result).toBeInstanceOf(Error))
      .and('should not modify', node => expect(node).not.toHaveProperty('isPartOf'))

      .when('"hasPart" is set to include "@id"', node =>
        edit(node, () => captureError(() => (node.hasPart = new Set(['_:other', '_:node']))))
      )

      .then('should throw', (_, { result }) => expect(result).toBeInstanceOf(Error))
      .and('should not modify', node => expect(node).not.toHaveProperty('hasPart'))

      .when('a value of "hasPart" is added to "identifier"', node =>
        edit(node, () => {
          node.hasPart = new Set(['_:part']);

          return captureError(() => node.identifier?.add('_:part'));
        })
      )

      .then('should throw', (_, { result }) => expect(result).toBeInstanceOf(Error))
      .and('should not modify "identifier"', node =>
        expect(Array.from(node.identifier ?? [])).toEqual(['urn:example:alias'])
      )

      .when('the value is deleted from "hasPart" first, then added to "identifier"', node => {
        update(node, () => {
          node.hasPart?.delete('_:part');
          node.identifier?.add('_:part');
        });
      })

      .then('should move the value', node => {
        expect(node).not.toHaveProperty('hasPart');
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

        return node;
      })

      .when('set to a Set with some values replaced', node =>
        update(node, () => (node.hasPart = new Set(['_:b', '_:c'])))
      )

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

        return node;
      })

      .when('set to a spread of itself', node => update(node, () => (node.hasPart = new Set(node.hasPart))))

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
      .given('a node', () => new Node('_:node'))

      .when('set to a date', node => {
        const date = new Date(1_000);

        update(node, () => (node.temporal = date));

        return date;
      })

      .then('should have a copy of the date', (node, date) => {
        expect(node.temporal).not.toBe(date);
        expect(node.temporal?.getTime()).toBe(1_000);
      })
      .and('should be frozen', node => expect(() => node.temporal?.setTime(0)).toThrow())

      .when('set to an invalid date', node => edit(node, () => captureError(() => (node.temporal = new Date(NaN)))))

      .then('should throw', (_, { result }) => expect(result).toBeInstanceOf(TypeError))

      .when('set to a non-date', node =>
        edit(node, () => captureError(() => ((node as { temporal: unknown }).temporal = 1_000)))
      )

      .then('should throw', (_, { result }) => expect(result).toBeInstanceOf(TypeError));
  },
  facility
);

scenario(
  'Custom properties',
  bdd => {
    bdd
      .given('a node', () => new Node('_:node'))

      .when('a custom property is set', node => {
        update(node, () => (node['name'] = ['John Doe']));
      })

      .then('should have the property', node => expect(node['name']).toEqual(['John Doe']))
      .and('should be enumerable', node => expect({ ...node }).toHaveProperty('name', ['John Doe']))

      .when('an invalid value is pushed', node =>
        edit(node, () => captureError(() => (node['name'] as unknown[]).push({})))
      )

      .then('should throw', (_, { result }) => expect(result).toBeInstanceOf(TypeError))

      .when('set to a non-array', node => edit(node, () => captureError(() => (node['name'] = 'John Doe'))))

      .then('should throw', (_, { result }) => expect(result).toBeInstanceOf(TypeError))

      .when('deleted', node => {
        update(node, () => delete node['name']);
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
        const node = new Node('_:node');

        update(node, () => {
          node['@type'] = new Set(['Person']);
          node.identifier = new Set(['urn:a']);
          node.temporal = new Date(1_000);
          node['name'] = ['John Doe'];
        });
        node[UndoableSymbol.checkpoint]();

        return node;
      })

      .when('modified and restored', node => {
        update(node, () => {
          node['@type'] = new Set(['Employee']);
          node.identifier = new Set(['urn:b']);
          node.temporal = new Date(2_000);
          (node['name'] as string[]).push('Johnny');
          node['age'] = [30];
        });
        addPart(node, 'hasPart', '_:a');
        node[UndoableSymbol.restore]();
      })

      .then('should restore "@type"', node => expect(Array.from(node['@type'])).toEqual(['Person']))
      .and('should restore "identifier"', node => expect(Array.from(node.identifier ?? [])).toEqual(['urn:a']))
      .and('should restore "temporal"', node => expect(node.temporal?.getTime()).toBe(1_000))
      .and('should restore custom properties', node => {
        expect(node['name']).toEqual(['John Doe']);
        expect(node).not.toHaveProperty('age');
      })
      .and('should restore "hasPart" to absent', node => expect(node).not.toHaveProperty('hasPart'))

      .when('restored while being updated', node =>
        edit(node, () => captureError(() => node[UndoableSymbol.restore]()))
      )

      .then('should throw', (_, { result }) => expect(result).toBeInstanceOf(Error));
  },
  facility
);

scenario(
  'A failed setter',
  bdd => {
    bdd
      .given('a node with "@type", "hasPart" and a custom property', () => {
        const node = new Node('_:node');

        update(node, () => {
          node['@type'] = new Set(['Thing', 'Person']);
          node.hasPart = new Set(['_:a']);
          node['name'] = ['John Doe'];
        });

        return node;
      })

      .when('the "@type" setter throws and the error is caught', node =>
        edit(node, () => captureError(() => ((node as { '@type': unknown })['@type'] = ['Employee', ''])))
      )

      .then('should throw from the setter', (_, { result }) => expect(result).toBeInstanceOf(TypeError))
      .and('should not modify "@type"', node => expect(Array.from(node['@type'])).toEqual(['Thing', 'Person']))
      .and('should consider the error handled', (_, { error }) => expect(error).toBeUndefined())

      .when('the "hasPart" setter throws and the error is caught', node =>
        edit(node, () => captureError(() => (node.hasPart = new Set(['_:b', '_:node']))))
      )

      .then('should throw from the setter', (_, { result }) => expect(result).toBeInstanceOf(Error))
      .and('should not modify "hasPart"', node => expect(Array.from(node.hasPart ?? [])).toEqual(['_:a']))
      .and('should not report changes', (_, { changes }) => expect(changes?.hasPart.added.size).toBe(0))
      .and('should consider the error handled', (_, { error }) => expect(error).toBeUndefined())

      .when('an existing custom property is set with an invalid value and the error is caught', node =>
        edit(node, () => captureError(() => (node['name'] = ['Johnny', {}])))
      )

      .then('should throw from the setter', (_, { result }) => expect(result).toBeInstanceOf(TypeError))
      .and('should not modify the property', node => expect(node['name']).toEqual(['John Doe']))
      .and('should consider the error handled', (_, { error }) => expect(error).toBeUndefined())

      .when('a new custom property is set with an invalid value and the error is caught', node =>
        edit(node, () => captureError(() => (node['age'] = [30, {}])))
      )

      .then('should throw from the setter', (_, { result }) => expect(result).toBeInstanceOf(TypeError))
      .and('should not add the property', node => expect(node).not.toHaveProperty('age'))
      .and('should consider the error handled', (_, { error }) => expect(error).toBeUndefined());
  },
  facility
);

scenario(
  'An updater which throws',
  bdd => {
    bdd
      .given('a node', () => new Node('_:node'))

      .when('the updater throws after modifying the node', node =>
        edit(node, () => {
          node['@type'] = new Set(['Person']);

          throw new Error('artificial');
        })
      )

      .then('should rethrow the error', (_, { error }) => expect(error).toHaveProperty('message', 'artificial'))
      .and('should be locked', node => expect(() => (node['@type'] = new Set(['Thing']))).toThrow())

      .when('updated inside its own updater', node => edit(node, () => update(node, () => {})))

      .then('should throw', (_, { error }) => expect(error).toBeInstanceOf(Error))
      .and('should be locked', node => expect(() => (node['@type'] = new Set(['Thing']))).toThrow());
  },
  facility
);

scenario(
  'Custom properties modified in-place',
  bdd => {
    bdd
      .given('a node with a custom property', () => {
        const node = new Node('_:node');

        update(node, () => (node['name'] = ['John', 'Doe']));
        node[UndoableSymbol.checkpoint]();

        return node;
      })

      // Array methods could leave holes temporarily, holes are checked after the updater returned.
      .when('an element is deleted', node => editAndRestore(node, () => delete (node['name'] as string[])[0]))

      .then('should throw', (_, { error }) => expect(error).toBeInstanceOf(TypeError))
      .and('should be locked', node => expect(() => ((node['name'] as string[])[0] = 'X')).toThrow())

      .when('a hole is made and then filled', node =>
        editAndRestore(node, () => {
          const name = node['name'] as string[];

          name.length = 3;
          name[2] = 'Smith';
        })
      )

      .then('should not throw', (_, { error }) => expect(error).toBeUndefined())

      .when('a hole is made and then the property is deleted', node =>
        editAndRestore(node, () => {
          (node['name'] as string[]).length = 10;
          delete node['name'];
        })
      )

      .then('should not throw', (_, { error }) => expect(error).toBeUndefined())

      .when('an invalid value is set', node =>
        edit(node, () => captureError(() => ((node['name'] as unknown[])[0] = {})))
      )

      .then('should throw', (_, { result }) => expect(result).toBeInstanceOf(TypeError))
      .and('should not modify', node => expect(node['name']).toEqual(['John', 'Doe']))

      .when('an accessor is defined', node =>
        edit(node, () =>
          captureError(() => Object.defineProperty(node['name'], 0, { configurable: true, get: () => 'X' }))
        )
      )

      .then('should throw', (_, { result }) => expect(result).toBeInstanceOf(TypeError))

      .when('spliced', node => edit(node, () => (node['name'] as string[]).splice(1, 1)))

      .then('should not throw', (_, { error }) => expect(error).toBeUndefined())
      .and('should modify', node => expect(node['name']).toEqual(['John']));
  },
  facility
);

scenario(
  'Properties backed by a container',
  bdd => {
    bdd
      .given('a node with "hasPart" and custom property', () => {
        const node = new Node('_:node');

        update(node, () => {
          node.hasPart = new Set(['_:a']);
          node['name'] = ['John Doe'];
        });
        node[UndoableSymbol.checkpoint]();

        return node;
      })

      .when('set to empty containers', node =>
        editAndRestore(node, () => {
          node.identifier = new Set();
          node['age'] = [];

          return { age: node['age'], identifier: node.identifier };
        })
      )

      .then('should return empty containers inside the updater', (_, { result }) => {
        expect(result?.identifier).toHaveProperty('size', 0);
        expect(result?.age).toEqual([]);
      })

      .when('emptied in-place', node => {
        const result = edit(node, () => {
          node.hasPart?.delete('_:a');
          (node['name'] as string[]).length = 0;
        });
        const present = { hasPart: 'hasPart' in node, name: 'name' in node };

        node[UndoableSymbol.restore]();

        return { ...result, present };
      })

      .then('should remove "hasPart"', (_, { present }) => expect(present.hasPart).toBe(false))
      .and('should remove the custom property', (_, { present }) => expect(present.name).toBe(false))
      .and('should report changes', (_, { changes }) =>
        expect(Array.from(changes?.hasPart.removed ?? [])).toEqual(['_:a'])
      )
      .and('should be restored', node => {
        expect(Array.from(node.hasPart ?? [])).toEqual(['_:a']);
        expect(node['name']).toEqual(['John Doe']);
      })

      .when('set to undefined', node =>
        editAndRestore(node, () => {
          node.hasPart = undefined;
          node['name'] = undefined;

          return { hasPart: node.hasPart, name: node['name'] };
        })
      )

      .then('should return undefined inside the updater', (_, { result }) => {
        expect(result?.hasPart).toBeUndefined();
        expect(result?.name).toBeUndefined();
      })
      .and('should report changes', (_, { changes }) =>
        expect(Array.from(changes?.hasPart.removed ?? [])).toEqual(['_:a'])
      )
      .and('should be restored', node => expect(Array.from(node.hasPart ?? [])).toEqual(['_:a']))

      .when('set to undefined, then set to a new set with the same value', node =>
        editAndRestore(node, () => {
          node.hasPart = undefined;
          node.hasPart = new Set(['_:a']);
        })
      )

      .then('should report no changes', (_, { changes }) => {
        expect(changes?.hasPart.added.size).toBe(0);
        expect(changes?.hasPart.removed.size).toBe(0);
      })

      .when('set to undefined, then added via a stale reference', node =>
        editAndRestore(node, () => {
          const hasPart = node.hasPart;

          node.hasPart = undefined;
          hasPart?.add('_:b');

          return { hasPart: node.hasPart };
        })
      )

      .then('should not be present', (_, { result }) => expect(result?.hasPart).toBeUndefined())
      .and('should discard the stale value', (_, { changes }) => {
        expect(changes?.hasPart.added.size).toBe(0);
        expect(Array.from(changes?.hasPart.removed ?? [])).toEqual(['_:a']);
      });
  },
  facility
);
