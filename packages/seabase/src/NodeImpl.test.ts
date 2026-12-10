import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assertAtTypeNotEmpty from './assertion/postUpsert/assertAtTypeNotEmpty.ts';
import assertNotSelfReferenced from './assertion/postUpsert/assertNotSelfReferenced.ts';
import { type Node } from './Node.ts';
import { addPart, assign, deletePart, NodeImpl, update, type NodeCommit } from './NodeImpl.ts';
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
  'NodeImpl is an expando object',
  bdd => {
    bdd
      .given('a node with properties', () => {
        const node = new NodeImpl('_:a');

        update(node, () => {
          node['@type'] = new Set(['Person']);
          node.identifier = new Set<NodeIdentifier>(['https://example.com/a']);
          node['name'] = ['John Doe'];
        });

        return node;
      })

      .when('it is read', () => {})

      .then('should be instance of NodeImpl', node => expect(node).toBeInstanceOf(NodeImpl))
      .and('should have "@id"', node => expect(node['@id']).toBe('_:a'))
      .and('should have "@type"', node => expect(Array.from(node['@type'])).toEqual(['Person']))
      .and('should have custom property', node => expect(Array.from(node['name'] as string[])).toEqual(['John Doe']))
      .and('should not have absent "hasPart"', node => {
        expect(node.hasPart).toBeUndefined();
        expect('hasPart' in node).toBe(false);
      })
      .and('should spread own keys', node =>
        expect(Object.keys({ ...node })).toEqual(['@id', '@type', 'identifier', 'name'])
      );
  },
  facility
);

scenario(
  'NodeImpl modified outside of update()',
  bdd => {
    bdd
      .given('a node', () => {
        const node = new NodeImpl('_:a');

        update(node, () => {
          node['@type'] = new Set(['Thing']);
          node['name'] = ['John Doe'];
        });

        return node;
      })

      .when('a property is set', node => captureError(() => (node['@type'] = new Set(['Person']))))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not change', node => expect(Array.from(node['@type'])).toEqual(['Thing']))

      .when('"@type" is mutated', node => captureError(() => node['@type'].add('Person')))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not change', node => expect(Array.from(node['@type'])).toEqual(['Thing']))

      .when('custom array is mutated', node => captureError(() => (node['name'] as string[]).push('Mary')))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not change', node => expect(Array.from(node['name'] as string[])).toEqual(['John Doe']));
  },
  facility
);

scenario(
  'NodeImpl validation in update()',
  bdd => {
    bdd
      .given('a node', () => new NodeImpl('_:a'))

      .when('"@id" is changed', node =>
        // @ts-expect-error "@id" of a node is read-only.
        captureError(() => update(node, () => ((node as Node)['@id'] = '_:b')))
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not change "@id"', node => expect(node['@id']).toBe('_:a'))

      .when('"@type" is emptied', node => captureError(() => update(node, () => node['@type'].clear())))

      .then('update() should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should be emptied', node => expect(node['@type'].size).toBe(0))
      .and('post-upsert assertion should throw', node => expect(() => assertAtTypeNotEmpty(node)).toThrow())

      .when('update() is nested', node => captureError(() => update(node, () => update(node, () => {}))))

      .then('should throw', (_, error) =>
        expect(error).toEqual(expect.objectContaining({ message: expect.stringContaining('update()') }))
      );
  },
  facility
);

scenario(
  'NodeImpl with custom array having holes',
  bdd => {
    bdd
      .given('a node with a custom property', () => {
        const node = new NodeImpl('_:a');

        update(node, () => {
          node['@type'] = new Set(['Person']);
          node['name'] = ['John Doe'];
        }).commit('checkpoint');

        return node;
      })

      .when('holes and undefined are added', node => {
        let valuesInUpdater: unknown[] | undefined;

        const { commit } = update(node, () => {
          const name = node['name'] as string[];

          name[3] = 'Mary';
          name.push(undefined as unknown as string, 'Alice');

          valuesInUpdater = [...name];
        });

        return { commit, valuesInUpdater };
      })

      .then('should read holes as undefined in the updater', (_, { valuesInUpdater }) =>
        expect(valuesInUpdater).toEqual(['John Doe', undefined, undefined, 'Mary', undefined, 'Alice'])
      )
      .and('should remove holes and undefined after update', node =>
        expect(node['name']).toEqual(['John Doe', 'Mary', 'Alice'])
      )

      .when('restored', (node, { commit }) => {
        commit('restore');

        return node;
      })

      .then('should restore the custom property', node => expect(node['name']).toEqual(['John Doe']))

      .when('the updater throws after adding holes', node =>
        captureError(() =>
          update(node, () => {
            delete (node['name'] as string[])[0];
            (node['name'] as string[]).push('Mary');

            throw new Error('Artificial');
          })
        )
      )

      .then('should throw', (_, error) => expect(error).toHaveProperty('message', 'Artificial'))
      .and('should remove holes after update', node => expect(node['name']).toEqual(['Mary']))

      .when('an invalid element is pushed', node =>
        captureError(() => update(node, () => (node['name'] as unknown[]).push({})))
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))
      .and('should not change the custom property', node => expect(node['name']).toEqual(['Mary']));
  },
  facility
);

scenario(
  'NodeImpl with custom array having only holes or undefined',
  bdd => {
    bdd
      .given('a node with a custom property', () => {
        const node = new NodeImpl('_:a');

        update(node, () => {
          node['@type'] = new Set(['Person']);
          node['name'] = ['John Doe'];
        });

        return node;
      })

      .when.oneOf([
        ['the only element is deleted', node => update(node, () => delete (node['name'] as string[])[0])],
        [
          'the only element is set to undefined',
          node => update(node, () => ((node['name'] as string[])[0] = undefined as unknown as string))
        ],
        [
          'assigned with an array of holes and undefined',
          // eslint-disable-next-line no-sparse-arrays
          node => update(node, () => (node['name'] = [, undefined] as unknown as string[]))
        ]
      ])

      .then('should remove the custom property', node => {
        expect(node['name']).toBeUndefined();
        expect('name' in node).toBe(false);
      });
  },
  facility
);

scenario(
  'NodeImpl assigned with custom array having holes',
  bdd => {
    bdd
      .given('a node', () => new NodeImpl('_:a'))

      .when('a plain array with holes and undefined is assigned', node => {
        // eslint-disable-next-line no-sparse-arrays
        const values = ['a', , undefined, 'b'] as unknown as string[];

        update(node, () => {
          node['@type'] = new Set(['Person']);
          node['name'] = values;
        });

        return values;
      })

      .then('should copy without holes and undefined', node => expect(node['name']).toEqual(['a', 'b']))
      // eslint-disable-next-line no-sparse-arrays
      .and('should not modify the assigned array', (_, values) => expect(values).toEqual(['a', , undefined, 'b']));
  },
  facility
);

scenario(
  'NodeImpl with detached custom array having holes',
  bdd => {
    bdd
      .given('a node with a custom property', () => {
        const node = new NodeImpl('_:a');

        update(node, () => {
          node['@type'] = new Set(['Person']);
          node['name'] = ['John', 'Doe'];
        });

        return node;
      })

      .when('a hole is added and the array is replaced', node => {
        let detached: string[] | undefined;

        update(node, () => {
          detached = node['name'] as string[];

          delete detached[0];
          node['name'] = ['Mary'];
        });

        return detached!;
      })

      .then('should not compact the detached array', (_, detached) => {
        expect(detached).toHaveLength(2);
        expect(0 in detached).toBe(false);
        expect(detached[1]).toBe('Doe');
      })
      .and('should attach the new array', node => expect(node['name']).toEqual(['Mary']));
  },
  facility
);

scenario(
  'NodeImpl setter is atomic',
  bdd => {
    bdd
      .given('a node with "hasPart"', () => {
        const node = new NodeImpl('_:a');

        update(node, () => {
          node.hasPart = new Set<NodeIdentifier>(['_:b']);
        });

        return node;
      })

      .when('"hasPart" is set to invalid values and the error is caught', node => {
        let error: unknown;

        update(node, () => {
          error = captureError(() => (node.hasPart = new Set(['_:c', 'invalid'] as NodeIdentifier[])));
        });

        return error;
      })

      .then('setter should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not change "hasPart"', node => expect(Array.from(node.hasPart ?? [])).toEqual(['_:b']))

      .when('"hasPart" references itself', node =>
        captureError(() => update(node, () => (node.hasPart = new Set<NodeIdentifier>(['_:a']))))
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error));
  },
  facility
);

scenario(
  'NodeImpl empty containers',
  bdd => {
    bdd
      .given('a node with "hasPart" and custom property', () => {
        const node = new NodeImpl('_:a');

        update(node, () => {
          node.hasPart = new Set<NodeIdentifier>(['_:b']);
          node['name'] = ['John Doe'];
        });

        return node;
      })

      .when('containers are emptied', node =>
        update(node, () => {
          node.hasPart?.clear();
          (node['name'] as string[]).length = 0;
        })
      )

      .then('should remove "hasPart"', node => expect(node.hasPart).toBeUndefined())
      .and('should remove custom property', node => expect('name' in node).toBe(false))
      .and('should not be in own keys', node => expect(Object.keys(node)).toEqual(['@id', '@type']));
  },
  facility
);

scenario(
  'NodeImpl commit',
  bdd => {
    bdd
      .given('a node checkpointed', () => {
        const node = new NodeImpl('_:a');

        const { commit } = update(node, () => {
          node['@type'] = new Set(['Person']);
          node['name'] = ['John Doe'];
          node.temporal = '1970-01-01T00:00:00.000Z';
        });

        commit('checkpoint');

        return { commit, node };
      })

      .when('the node is modified and restored', ({ commit, node }) => {
        const result = update(node, () => {
          node['@type'].add('Employee');
          (node['name'] as string[]).push('Johnny');
          node['title'] = ['Engineer'];
          node.isPartOf = new Set<NodeIdentifier>(['_:b']);
          node.temporal = undefined;
        });

        commit('restore');

        return result.commit;
      })

      .then('should return the same commit', ({ commit }, nextCommit: NodeCommit) => expect(nextCommit).toBe(commit))
      .and('should restore "@type"', ({ node }) => expect(Array.from(node['@type'])).toEqual(['Person']))
      .and('should restore custom property', ({ node }) => {
        expect(Array.from(node['name'] as string[])).toEqual(['John Doe']);
        expect('title' in node).toBe(false);
      })
      .and('should restore "isPartOf"', ({ node }) => expect(node.isPartOf).toBeUndefined())
      .and('should restore "temporal"', ({ node }) => expect(node.temporal).toBe('1970-01-01T00:00:00.000Z'));
  },
  facility
);

scenario(
  'NodeImpl failed update()',
  bdd => {
    bdd
      .given('a node checkpointed', () => {
        const node = new NodeImpl('_:a');

        const { commit } = update(node, () => {
          node['@type'] = new Set(['Person']);
          node.hasPart = new Set<NodeIdentifier>(['_:b']);
          node['name'] = ['John Doe'];
          node.temporal = '1970-01-01T00:00:00.000Z';
        });

        commit('checkpoint');

        return { commit, node };
      })

      .when('the updater throws', ({ node }) =>
        captureError(() =>
          update(node, () => {
            node['@type'].add('Employee');
            node.hasPart = new Set<NodeIdentifier>(['_:c']);
            (node['name'] as string[])[0] = 'Mary Doe';
            node.temporal = undefined;

            throw new Error('Artificial error');
          })
        )
      )

      .then('should throw', (_, error) => expect(error).toHaveProperty('message', 'Artificial error'))
      .and('should keep changes made before the error', ({ node }) => {
        expect(Array.from(node['@type'])).toEqual(['Person', 'Employee']);
        expect(Array.from(node.hasPart ?? [])).toEqual(['_:c']);
        expect(Array.from(node['name'] as string[])).toEqual(['Mary Doe']);
        expect(node.temporal).toBeUndefined();
      })
      .and('should restore to the last checkpoint', ({ commit, node }) => {
        commit('restore');

        expect(Array.from(node['@type'])).toEqual(['Person']);
        expect(Array.from(node.hasPart ?? [])).toEqual(['_:b']);
        expect(Array.from(node['name'] as string[])).toEqual(['John Doe']);
        expect(node.temporal).toBe('1970-01-01T00:00:00.000Z');
      });
  },
  facility
);

scenario(
  'NodeImpl switching custom properties',
  bdd => {
    bdd
      .given('a node with two custom properties checkpointed', () => {
        const node = new NodeImpl('_:a');

        const { commit } = update(node, () => {
          node['alternateName'] = ['Johnny'];
          node['name'] = ['John Doe'];
        });

        commit('checkpoint');

        return { commit, node };
      })

      .when('the properties are switched', ({ node }) =>
        update(node, () => {
          const alternateName = node['alternateName'];
          const name = node['name'];

          node['alternateName'] = name;
          node['name'] = alternateName;
        })
      )

      .then('should switch', ({ node }) => {
        expect(Array.from(node['alternateName'] as string[])).toEqual(['John Doe']);
        expect(Array.from(node['name'] as string[])).toEqual(['Johnny']);
      })

      .when('the properties are switched and restored', ({ commit, node }) => {
        update(node, () => {
          const alternateName = node['alternateName'];
          const name = node['name'];

          node['alternateName'] = name;
          node['name'] = alternateName;
        });

        commit('restore');
      })

      .then('should restore', ({ node }) => {
        expect(Array.from(node['alternateName'] as string[])).toEqual(['Johnny']);
        expect(Array.from(node['name'] as string[])).toEqual(['John Doe']);
      });
  },
  facility
);

scenario(
  'NodeImpl switching set properties',
  bdd => {
    bdd
      .given('a node with "hasPart" and "isPartOf" checkpointed', () => {
        const node = new NodeImpl('_:a');

        const { commit } = update(node, () => {
          node.hasPart = new Set<NodeIdentifier>(['_:b']);
          node.isPartOf = new Set<NodeIdentifier>(['_:c']);
        });

        commit('checkpoint');

        return { commit, node };
      })

      .when('the properties are switched', ({ node }) =>
        update(node, () => {
          const { hasPart, isPartOf } = node;

          node.hasPart = isPartOf;
          node.isPartOf = hasPart;
        })
      )

      .then('should switch', ({ node }) => {
        expect(Array.from(node.hasPart ?? [])).toEqual(['_:c']);
        expect(Array.from(node.isPartOf ?? [])).toEqual(['_:b']);
      })
      .and('should report changes', (_, { changes }) => {
        expect(changes.hasPart).toEqual({ added: new Set(['_:c']), removed: new Set(['_:b']) });
        expect(changes.isPartOf).toEqual({ added: new Set(['_:b']), removed: new Set(['_:c']) });
        expect(changes.identifier).toEqual({ added: new Set(), removed: new Set() });
      })

      .when('the properties are switched and restored', ({ commit, node }) => {
        update(node, () => {
          const { hasPart, isPartOf } = node;

          node.hasPart = isPartOf;
          node.isPartOf = hasPart;
        });

        commit('restore');
      })

      .then('should restore', ({ node }) => {
        expect(Array.from(node.hasPart ?? [])).toEqual(['_:b']);
        expect(Array.from(node.isPartOf ?? [])).toEqual(['_:c']);
      });
  },
  facility
);

/** Creates a node with "identifier" of "urn:a:1" and "urn:a:2", checkpointed. */
function createNodeWithIdentifier(): { readonly commit: NodeCommit; readonly node: NodeImpl } {
  const node = new NodeImpl('_:a');

  const { commit } = update(node, () => {
    node.identifier = new Set<NodeIdentifier>(['urn:a:1', 'urn:a:2']);
  });

  commit('checkpoint');

  return { commit, node };
}

scenario(
  'NodeImpl replacing set property while holding the original set',
  bdd => {
    bdd
      .given('a node with "identifier" checkpointed', createNodeWithIdentifier)

      .when('"identifier" is replaced', ({ node }) => {
        let original: ReadonlySet<NodeIdentifier> | undefined;

        const { changes } = update(node, () => {
          original = node.identifier;
          node.identifier = new Set<NodeIdentifier>(['urn:a:2', 'urn:a:3']);
        });

        return { changes, original };
      })

      .then('should keep values of the original set', (_, { original }) =>
        expect(Array.from(original ?? [])).toEqual(['urn:a:1', 'urn:a:2'])
      )
      .and('should replace', ({ node }) => expect(Array.from(node.identifier ?? [])).toEqual(['urn:a:2', 'urn:a:3']))
      .and('should report changes against the original values', (_, { changes }) =>
        expect(changes.identifier).toEqual({ added: new Set(['urn:a:3']), removed: new Set(['urn:a:1']) })
      );
  },
  facility
);

scenario(
  'NodeImpl removing set property while holding the original set',
  bdd => {
    bdd
      .given('a node with "identifier" checkpointed', createNodeWithIdentifier)

      .when('"identifier" is removed', ({ node }) => {
        let original: ReadonlySet<NodeIdentifier> | undefined;

        const { changes } = update(node, () => {
          original = node.identifier;
          node.identifier = undefined;
        });

        return { changes, original };
      })

      .then('should keep values of the original set', (_, { original }) =>
        expect(Array.from(original ?? [])).toEqual(['urn:a:1', 'urn:a:2'])
      )
      .and('should remove', ({ node }) => expect(node.identifier).toBeUndefined())
      .and('should report changes', (_, { changes }) =>
        expect(changes.identifier).toEqual({ added: new Set(), removed: new Set(['urn:a:1', 'urn:a:2']) })
      );
  },
  facility
);

scenario(
  'NodeImpl modifying detached set property',
  bdd => {
    bdd
      .given('a node with "identifier" checkpointed', createNodeWithIdentifier)

      .when('the original set is modified before and after it is replaced', ({ node }) =>
        update(node, () => {
          const original = node.identifier as Set<NodeIdentifier>;

          original.add('urn:a:4');
          node.identifier = new Set<NodeIdentifier>(['urn:a:3']);
          original.add('urn:a:5');
        })
      )

      .then('should not affect the node', ({ node }) => expect(Array.from(node.identifier ?? [])).toEqual(['urn:a:3']))
      .and('should report changes against the values before update', (_, { changes }) =>
        expect(changes.identifier).toEqual({ added: new Set(['urn:a:3']), removed: new Set(['urn:a:1', 'urn:a:2']) })
      )

      .when('restored', ({ commit }) => commit('restore'))

      .then('should restore', ({ node }) => expect(Array.from(node.identifier ?? [])).toEqual(['urn:a:1', 'urn:a:2']));
  },
  facility
);

scenario(
  'NodeImpl replacing set property multiple times',
  bdd => {
    bdd
      .given('a node with "identifier" checkpointed', createNodeWithIdentifier)

      .when('replaced, modified in-place, and replaced again', ({ node }) =>
        update(node, () => {
          node.identifier = new Set<NodeIdentifier>(['urn:a:3']);
          (node.identifier as Set<NodeIdentifier>).add('urn:a:4');
          node.identifier = new Set<NodeIdentifier>([...(node.identifier ?? []), 'urn:a:1']);
        })
      )

      .then('should replace', ({ node }) =>
        expect(Array.from(node.identifier ?? [])).toEqual(['urn:a:3', 'urn:a:4', 'urn:a:1'])
      )
      .and('should report net changes', (_, { changes }) =>
        expect(changes.identifier).toEqual({ added: new Set(['urn:a:3', 'urn:a:4']), removed: new Set(['urn:a:2']) })
      )

      .when('checkpointed, then replaced and restored', ({ commit, node }) => {
        commit('checkpoint');

        update(node, () => {
          node.identifier = new Set<NodeIdentifier>(['urn:a:9']);
        });

        commit('restore');
      })

      .then('should restore to the last checkpoint', ({ node }) =>
        expect(Array.from(node.identifier ?? [])).toEqual(['urn:a:3', 'urn:a:4', 'urn:a:1'])
      );
  },
  facility
);

scenario(
  'NodeImpl "temporal" must be an ISO timestamp',
  bdd => {
    bdd
      .given('a node with "temporal"', () => {
        const node = new NodeImpl('_:a');

        update(node, () => {
          node.temporal = '1970-01-01T00:00:00.000Z';
        });

        return node;
      })

      .when('"temporal" is set to a Date', node =>
        captureError(() =>
          update(node, () => {
            // @ts-expect-error "temporal" of a node must be a string.
            (node as Node).temporal = new Date(1);
          })
        )
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty('message', '"temporal" must be an ISO timestamp')
      )
      .and('should not change', node => expect(node.temporal).toBe('1970-01-01T00:00:00.000Z'))

      .when('"temporal" is set to a date without time', node =>
        captureError(() => update(node, () => (node.temporal = '1970-01-02')))
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty('message', '"temporal" must be an ISO timestamp')
      )
      .and('should not change', node => expect(node.temporal).toBe('1970-01-01T00:00:00.000Z'))

      .when('"temporal" is set to an ISO timestamp with offset', node =>
        update(node, () => (node.temporal = '1970-01-02T08:00:00+08:00'))
      )

      .then('should change', node => expect(node.temporal).toBe('1970-01-02T08:00:00+08:00'))

      .when('"temporal" is set to undefined', node => update(node, () => (node.temporal = undefined)))

      .then('should remove', node => expect('temporal' in node).toBe(false));
  },
  facility
);

scenario(
  'NodeImpl parts modified by friends',
  bdd => {
    bdd
      .given('a node', () => new NodeImpl('_:a'))

      .when('addPart() is called outside of update()', node => addPart(node, 'hasPart', '_:b'))

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should add to "hasPart"', node => expect(Array.from(node.hasPart ?? [])).toEqual(['_:b']))

      .when('deletePart() is called outside of update()', node => deletePart(node, 'hasPart', '_:b'))

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should remove "hasPart"', node => expect(node.hasPart).toBeUndefined());
  },
  facility
);

scenario(
  'NodeImpl "@context"',
  bdd => {
    bdd
      .given('a node', () => new NodeImpl('_:a'))

      .when('"@context" is read', node => node['@context'])

      .then('should be undefined', (_, value) => expect(value).toBeUndefined())
      .and('should not be an own property', node => expect('@context' in node).toBe(false))

      .when('"@context" is set', node =>
        captureError(() =>
          update(node, () => {
            // @ts-expect-error "@context" is read-only.
            node['@context'] = 'https://schema.org';
          })
        )
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty('message', 'Property "@context" is not supported')
      )

      .when('assigned with "@context" of undefined', node =>
        update(node, () => assign(node, { '@context': undefined, '@id': '_:a', '@type': new Set(['Person']) }))
      )

      .then('should assign', node => expect(Array.from(node['@type'])).toEqual(['Person']));
  },
  facility
);

/** Updates the node and runs post-upsert assertions, on failure, restores the node like the graph does and returns the error. */
function tryUpdate(node: NodeImpl, fn: () => void): unknown {
  const { commit } = update(node, () => {});

  commit('checkpoint');

  const error = captureError(() => {
    update(node, fn);
    assertNotSelfReferenced(node);
  });

  commit(error ? 'restore' : 'checkpoint');

  return error;
}

scenario(
  'NodeImpl with "@id" in "identifier"',
  bdd => {
    bdd
      .given('a node', () => new NodeImpl('_:person'))

      .when('assigned with its "@id" in "identifier"', node =>
        tryUpdate(node, () =>
          assign(node, {
            '@id': '_:person',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person', '_:person'])
          })
        )
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty('message', 'Value of "@id" must not appear in the "identifier" property')
      )
      .and('should not change', node => expect(node.identifier).toBeUndefined())

      .when('assigned with "identifier" different from "@id"', node =>
        tryUpdate(node, () =>
          assign(node, {
            '@id': '_:person',
            '@type': new Set(['Person']),
            identifier: new Set(['urn:com-example:person'])
          })
        )
      )

      .then('should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should assign', node => expect(Array.from(node.identifier ?? [])).toEqual(['urn:com-example:person']));
  },
  facility
);

for (const key of ['hasPart', 'isPartOf'] as const) {
  scenario(
    `NodeImpl with "${key}"`,
    bdd => {
      const init: Node = {
        '@id': '_:person',
        '@type': new Set(['Person']),
        identifier: new Set(['urn:com-example:person'])
      };

      bdd
        .given('a node with "identifier"', () => {
          const node = new NodeImpl('_:person');

          tryUpdate(node, () => assign(node, init));

          return node;
        })

        .when(`assigned with "${key}" containing its "@id"`, node =>
          tryUpdate(node, () => assign(node, { ...init, [key]: new Set(['_:other', '_:person']) }))
        )

        .then('should throw', (_, error) =>
          expect(error).toHaveProperty(
            'message',
            `"${key}" property must not contains "@id" or "identifier" of this node`
          )
        )
        .and(`should not change "${key}"`, node => expect(node[key]).toBeUndefined())

        .when(`assigned with "${key}" containing its "identifier"`, node =>
          tryUpdate(node, () => assign(node, { ...init, [key]: new Set(['urn:com-example:person']) }))
        )

        .then('should throw', (_, error) =>
          expect(error).toHaveProperty(
            'message',
            `"${key}" property must not contains "@id" or "identifier" of this node`
          )
        )
        .and(`should not change "${key}"`, node => expect(node[key]).toBeUndefined())

        .when(`assigned with "${key}" containing other nodes only`, node =>
          tryUpdate(node, () => assign(node, { ...init, [key]: new Set(['_:other', 'urn:com-example:other']) }))
        )

        .then('should not throw', (_, error) => expect(error).toBeUndefined())
        .and(`should assign "${key}"`, node =>
          expect(Array.from(node[key] ?? [])).toEqual(['_:other', 'urn:com-example:other'])
        );
    },
    facility
  );
}

scenario(
  'NodeImpl assigned when new',
  bdd => {
    bdd
      .given('a new node and an init object', () => ({
        init: {
          '@id': '_:a',
          '@type': new Set(['Person']),
          hasPart: new Set(['_:child']),
          identifier: new Set(['urn:com-example:a']),
          isPartOf: undefined,
          name: ['John Doe']
        },
        node: new NodeImpl('_:a')
      }))

      .when('assign() is called inside update()', ({ init, node }) => update(node, () => assign(node, init)))

      .then('should copy "@type"', ({ init, node }) => {
        expect(Array.from(node['@type'])).toEqual(['Person']);
        expect(node['@type']).not.toBe(init['@type']);
      })
      .and('should copy "hasPart"', ({ init, node }) => {
        expect(Array.from(node.hasPart ?? [])).toEqual(['_:child']);
        expect(node.hasPart).not.toBe(init.hasPart);
      })
      .and('should copy "identifier"', ({ node }) =>
        expect(Array.from(node.identifier ?? [])).toEqual(['urn:com-example:a'])
      )
      .and('should not have "isPartOf"', ({ node }) => expect(Object.hasOwn(node, 'isPartOf')).toBe(false))
      .and('should copy custom property', ({ node }) => expect(node['name']).toEqual(['John Doe']))
      .and('should return changes', (_, { changes }) => {
        expect(Array.from(changes.hasPart.added)).toEqual(['_:child']);
        expect(Array.from(changes.identifier.added)).toEqual(['urn:com-example:a']);
        expect(changes.isPartOf.added.size).toBe(0);
      })
      .and('should be restorable to empty', ({ node }, { commit }) => {
        commit('restore');

        expect(node['@type'].size).toBe(0);
        expect(node.hasPart).toBeUndefined();
        expect(node.identifier).toBeUndefined();
      });
  },
  facility
);

scenario(
  'NodeImpl assigned with invalid value',
  bdd => {
    bdd
      .given('a new node', () => new NodeImpl('_:a'))

      .when('assigned with "hasPart" containing its "@id"', node =>
        captureError(() => update(node, () => assign(node, { '@type': new Set(['Thing']), hasPart: new Set(['_:a']) })))
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not have "hasPart"', node => expect(node.hasPart).toBeUndefined())
      .and('should not have "@type" assigned before the invalid value', node => expect(node['@type'].size).toBe(0));
  },
  facility
);

scenario(
  'NodeImpl assigned in one shot',
  bdd => {
    bdd
      .given('a node with "name"', () => {
        const node = new NodeImpl('_:a');
        const { commit } = update(node, () => assign(node, { '@type': new Set(['Person']), name: ['John Doe'] }));

        commit('checkpoint');

        return node;
      })

      .when.oneOf([
        [
          'assigned with a valid value followed by an invalid value',
          node =>
            captureError(() =>
              update(node, () =>
                assign(node, {
                  '@type': new Set(['Doctor']),
                  hasPart: new Set(['_:child']),
                  name: ['Johnny'],
                  nickname: [{}]
                })
              )
            )
        ],
        [
          'assigned with valid values and beforeWrite() throws',
          node =>
            captureError(() =>
              update(node, () =>
                assign(node, { '@type': new Set(['Doctor']), hasPart: new Set(['_:child']), name: ['Johnny'] }, () => {
                  throw new Error('Artificial error');
                })
              )
            )
        ]
      ])

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not change "@type"', node => expect(Array.from(node['@type'])).toEqual(['Person']))
      .and('should not change "hasPart"', node => expect(node.hasPart).toBeUndefined())
      .and('should not change "name"', node => expect(node['name']).toEqual(['John Doe']));
  },
  facility
);

scenario(
  'NodeImpl assigned with beforeWrite()',
  bdd => {
    bdd
      .given('a node with "name"', () => {
        const node = new NodeImpl('_:a');
        const { commit } = update(node, () => assign(node, { '@type': new Set(['Person']), name: ['John Doe'] }));

        commit('checkpoint');

        return node;
      })

      .when('assigned with valid values', node => {
        const nameInBeforeWrite: unknown[] = [];

        update(node, () =>
          assign(node, { '@type': new Set(['Person']), name: ['Johnny'] }, () => nameInBeforeWrite.push(node['name']))
        );

        return nameInBeforeWrite;
      })

      .then('should call beforeWrite() before writing', (_, nameInBeforeWrite) =>
        expect(nameInBeforeWrite).toEqual([['John Doe']])
      )
      .and('should write', node => expect(node['name']).toEqual(['Johnny']));
  },
  facility
);

/** Creates an array whose first element is read by a getter, returning `values` in order, then throwing. */
function createChangingArray(values: readonly unknown[]): { array: unknown[]; readonly readCount: number } {
  let readCount = 0;
  const array: unknown[] = [];

  Object.defineProperty(array, 0, {
    enumerable: true,
    get() {
      if (readCount >= values.length) {
        throw new Error('Artificial error');
      }

      return values[readCount++];
    }
  });

  return {
    array,
    get readCount() {
      return readCount;
    }
  };
}

scenario(
  'NodeImpl reads each element of the assigned custom array once',
  bdd => {
    bdd
      .given('a node with "name" and an array whose element is a string on first read and an object after', () => {
        const node = new NodeImpl('_:a');

        update(node, () => assign(node, { '@type': new Set(['Person']), name: ['John Doe'] }));

        return { changingArray: createChangingArray(['Johnny', {}]), node };
      })

      .when.oneOf<unknown>([
        [
          'the array is set via setter',
          ({ changingArray, node }) => captureError(() => update(node, () => (node['name'] = changingArray.array)))
        ],
        [
          'the array is assigned with other properties',
          ({ changingArray, node }) =>
            captureError(() =>
              update(node, () =>
                assign(node, { '@type': new Set(['Doctor']), hasPart: new Set(['_:child']), name: changingArray.array })
              )
            )
        ]
      ])

      .then('should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should read the element once', ({ changingArray }) => expect(changingArray.readCount).toBe(1))
      .and('should store the value of the first read', ({ node }) => expect(node['name']).toEqual(['Johnny']));
  },
  facility
);

scenario(
  'NodeImpl assigned with a custom array whose element throws on second read',
  bdd => {
    bdd
      .given('a node with "name"', () => {
        const node = new NodeImpl('_:a');

        update(node, () => assign(node, { '@type': new Set(['Person']), name: ['John Doe'] }));

        return node;
      })

      .when('assigned with other properties and an array whose element can only be read once', node => {
        const { array } = createChangingArray(['Johnny']);

        return captureError(() =>
          update(node, () => assign(node, { '@type': new Set(['Doctor']), hasPart: new Set(['_:child']), name: array }))
        );
      })

      .then('should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should change "@type"', node => expect(Array.from(node['@type'])).toEqual(['Doctor']))
      .and('should change "hasPart"', node => expect(Array.from(node.hasPart ?? [])).toEqual(['_:child']))
      .and('should change "name"', node => expect(node['name']).toEqual(['Johnny']));
  },
  facility
);
