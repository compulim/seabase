import { Symbol as UndoableSymbol } from '@compulim/undoability';
import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assertAtTypeNotEmpty from './assertion/postEdit/assertAtTypeNotEmpty.ts';
import assertNotSelfReferenced from './assertion/postEdit/assertNotSelfReferenced.ts';
import { type Node } from './Node.ts';
import {
  NodeImpl,
  addPart as nodeAddPart,
  commit as nodeCommit,
  deletePart as nodeDeletePart,
  housekeep as nodeHousekeep,
  isDeleted as nodeIsDeleted,
  markDeleted as nodeMarkDeleted,
  type LinkPropertyKey
} from './NodeImpl.ts';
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

/** Creates a mock owner, like the graph, the node is only writable when unlocked. */
function createOwner() {
  const owner = {
    beforeWrite: mock.fn((_node: NodeImpl): void => {
      if (owner.locked) {
        throw new Error('Node is not writable');
      }
    }),
    locked: true,
    onAdd: mock.fn((_node: NodeImpl, _key: LinkPropertyKey, _value: NodeIdentifier): void => {}),
    onDelete: mock.fn((_node: NodeImpl, _key: LinkPropertyKey, _value: NodeIdentifier): void => {})
  };

  return owner;
}

type MockOwner = ReturnType<typeof createOwner>;

const owners = new WeakMap<NodeImpl, MockOwner>();

/** Creates a node with a locked mock owner. */
function createNode(atId: NodeIdentifier = '_:a'): NodeImpl {
  const owner = createOwner();
  const node = new NodeImpl(atId, owner);

  owners.set(node, owner);

  return node;
}

function ownerOf(node: NodeImpl): MockOwner {
  const owner = owners.get(node);

  if (!owner) {
    throw new Error('Node was not created by createNode()');
  }

  return owner;
}

/** Unlocks the node and runs the editor, then housekeeps the node like the graph does when the transactor returns. */
function edit(node: NodeImpl, fn: () => void): void {
  const owner = ownerOf(node);

  owner.locked = false;

  try {
    fn();
  } finally {
    owner.locked = true;
  }

  nodeHousekeep(node);
}

/** Creates a node, edits it, then checkpoints it, calls to the owner are reset. */
function createCheckpointedNode(fn: (node: NodeImpl) => void, atId?: NodeIdentifier): NodeImpl {
  const node = createNode(atId);
  const { beforeWrite, onAdd, onDelete } = ownerOf(node);

  edit(node, () => fn(node));
  nodeCommit(node, UndoableSymbol.checkpoint);

  beforeWrite.mock.resetCalls();
  onAdd.mock.resetCalls();
  onDelete.mock.resetCalls();

  return node;
}

/** Returns "key" and "value" of every call to `onAdd()` or `onDelete()` of the owner, then resets the calls. */
function takeLinkChanges(node: NodeImpl): {
  readonly added: readonly (readonly [LinkPropertyKey, NodeIdentifier])[];
  readonly deleted: readonly (readonly [LinkPropertyKey, NodeIdentifier])[];
} {
  const { onAdd, onDelete } = ownerOf(node);

  const added = onAdd.mock.calls.map(({ arguments: [, key, value] }) => [key, value] as const);
  const deleted = onDelete.mock.calls.map(({ arguments: [, key, value] }) => [key, value] as const);

  onAdd.mock.resetCalls();
  onDelete.mock.resetCalls();

  return { added, deleted };
}

scenario(
  'NodeImpl is an expando object',
  bdd => {
    bdd
      .given('a node with properties', () =>
        createCheckpointedNode(node => {
          node['@type'] = new Set(['Person']);
          node.identifier = new Set<NodeIdentifier>(['https://example.com/a']);
          node['name'] = ['John Doe'];
        })
      )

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
      )
      .and('should not be deleted', node => expect(nodeIsDeleted(node)).toBe(false));
  },
  facility
);

scenario(
  'NodeImpl constructed with invalid "@id"',
  bdd => {
    bdd
      .given('an owner', () => createOwner())

      .when('constructed with an invalid "@id"', owner =>
        captureError(() => new NodeImpl('invalid' as NodeIdentifier, owner))
      )

      .then('should throw', (_, error) => expect(error).toHaveProperty('message', '"@id" must be a node identifier'));
  },
  facility
);

scenario(
  'NodeImpl modified when the owner rejects writes',
  bdd => {
    bdd
      .given('a node locked by the owner', () =>
        createCheckpointedNode(node => {
          node['@type'] = new Set(['Thing']);
          node.hasPart = new Set<NodeIdentifier>(['_:b']);
          node['name'] = ['John Doe'];
          node.temporal = '1970-01-01T00:00:00.000Z';
        })
      )

      .when.oneOf<unknown>([
        ['"@type" is set', node => captureError(() => (node['@type'] = new Set(['Person'])))],
        ['"@type" is mutated', node => captureError(() => node['@type'].add('Person'))],
        ['"hasPart" is set', node => captureError(() => (node.hasPart = new Set<NodeIdentifier>(['_:c'])))],
        ['"hasPart" is mutated', node => captureError(() => node.hasPart?.add('_:c'))],
        ['"hasPart" is cleared', node => captureError(() => node.hasPart?.clear())],
        ['"hasPart" is removed', node => captureError(() => delete node.hasPart)],
        ['"temporal" is set', node => captureError(() => (node.temporal = undefined))],
        ['custom property is set', node => captureError(() => (node['name'] = ['Mary']))],
        ['custom property is removed', node => captureError(() => delete node['name'])],
        ['custom array is mutated', node => captureError(() => (node['name'] as string[]).push('Mary'))]
      ])

      .then('should throw', (_, error) => expect(error).toHaveProperty('message', 'Node is not writable'))
      .and('should not change', node => {
        expect(Array.from(node['@type'])).toEqual(['Thing']);
        expect(Array.from(node.hasPart ?? [])).toEqual(['_:b']);
        expect(node['name']).toEqual(['John Doe']);
        expect(node.temporal).toBe('1970-01-01T00:00:00.000Z');
      })
      .and('should not notify the owner', node => expect(takeLinkChanges(node)).toEqual({ added: [], deleted: [] }));
  },
  facility
);

scenario(
  'NodeImpl calls beforeWrite() of the owner',
  bdd => {
    bdd
      .given('a node with "hasPart" and custom property', () =>
        createCheckpointedNode(node => {
          node['@type'] = new Set(['Thing']);
          node.hasPart = new Set<NodeIdentifier>(['_:b']);
          node['name'] = ['John Doe'];
        })
      )

      .when('every kind of write is made', node => {
        edit(node, () => {
          node['@type'] = new Set(['Person']);
          node['@type'].add('Employee');
          node.hasPart?.add('_:c');
          node.hasPart?.delete('_:c');
          node.identifier = new Set<NodeIdentifier>(['urn:a']);
          node.temporal = '1970-01-01T00:00:00.000Z';
          node['name'] = ['Mary'];
          (node['name'] as string[]).push('Doe');
          delete node['name'];
        });
      })

      .then('should call beforeWrite() before every write', node =>
        expect(ownerOf(node).beforeWrite.mock.callCount()).toBe(9)
      )
      .and('should pass the node to beforeWrite()', node =>
        expect(ownerOf(node).beforeWrite.mock.calls.every(({ arguments: [target] }) => target === node)).toBe(true)
      );
  },
  facility
);

scenario(
  'NodeImpl validation',
  bdd => {
    bdd
      .given('a node', () => createNode())

      .when('"@id" is changed', node =>
        // @ts-expect-error "@id" of a node is read-only.
        captureError(() => edit(node, () => ((node as Node)['@id'] = '_:b')))
      )

      .then('should throw', (_, error) => expect(error).toHaveProperty('message', '"@id" of a node cannot be changed'))
      .and('should not change "@id"', node => expect(node['@id']).toBe('_:a'))

      .when('"@type" is set to a non-Set', node => captureError(() => edit(node, () => (node['@type'] = ['Person']))))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))
      .and('should not change "@type"', node => expect(node['@type'].size).toBe(0))

      .when('"@type" is emptied', node =>
        captureError(() =>
          edit(node, () => {
            node['@type'].add('Person');
            node['@type'].clear();
          })
        )
      )

      .then('should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should be emptied', node => expect(node['@type'].size).toBe(0))
      .and('post-edit assertion should throw', node => expect(() => assertAtTypeNotEmpty(node)).toThrow())

      .when('a property is defined', node =>
        captureError(() => edit(node, () => Object.defineProperty(node, 'name', { value: ['John Doe'] })))
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))
      .and('should not define', node => expect('name' in node).toBe(false))

      .when('extensions are prevented', node => captureError(() => Object.preventExtensions(node)))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError));
  },
  facility
);

scenario(
  'NodeImpl with custom array having holes',
  bdd => {
    bdd
      .given('a node with a custom property', () =>
        createCheckpointedNode(node => {
          node['@type'] = new Set(['Person']);
          node['name'] = ['John Doe'];
        })
      )

      .when('holes and undefined are added', node => {
        let valuesInEditor: unknown[] | undefined;

        edit(node, () => {
          const name = node['name'] as string[];

          name[3] = 'Mary';
          name.push(undefined as unknown as string, 'Alice');

          valuesInEditor = [...name];
        });

        return valuesInEditor;
      })

      .then('should read holes as undefined in the editor', (_, valuesInEditor) =>
        expect(valuesInEditor).toEqual(['John Doe', undefined, undefined, 'Mary', undefined, 'Alice'])
      )
      .and('should remove holes and undefined after housekeep', node =>
        expect(node['name']).toEqual(['John Doe', 'Mary', 'Alice'])
      )

      .when('restored', node => nodeCommit(node, UndoableSymbol.restore))

      .then('should restore the custom property', node => expect(node['name']).toEqual(['John Doe']))

      .when('the editor throws after adding holes', node =>
        captureError(() =>
          edit(node, () => {
            delete (node['name'] as string[])[0];
            (node['name'] as string[]).push('Mary');

            throw new Error('Artificial');
          })
        )
      )

      .then('should throw', (_, error) => expect(error).toHaveProperty('message', 'Artificial'))
      .and('should keep holes without housekeep', node => {
        expect(node['name']).toHaveLength(2);
        expect(0 in (node['name'] as string[])).toBe(false);
      })

      .when('housekept', node => nodeHousekeep(node))

      .then('should remove holes', node => expect(node['name']).toEqual(['Mary']))

      .when('restored', node => nodeCommit(node, UndoableSymbol.restore))

      .then('should restore to the last checkpoint', node => expect(node['name']).toEqual(['John Doe']))

      .when('an invalid element is pushed', node =>
        captureError(() => edit(node, () => (node['name'] as unknown[]).push({})))
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))
      .and('should not change the custom property', node => expect(node['name']).toEqual(['John Doe']));
  },
  facility
);

scenario(
  'NodeImpl with custom array having only holes or undefined',
  bdd => {
    bdd
      .given('a node with a custom property', () =>
        createCheckpointedNode(node => {
          node['@type'] = new Set(['Person']);
          node['name'] = ['John Doe'];
        })
      )

      .when.oneOf([
        ['the only element is deleted', node => edit(node, () => delete (node['name'] as string[])[0])],
        [
          'the only element is set to undefined',
          node => edit(node, () => ((node['name'] as string[])[0] = undefined as unknown as string))
        ],
        [
          'assigned with an array of holes and undefined',
          // eslint-disable-next-line no-sparse-arrays
          node => edit(node, () => (node['name'] = [, undefined] as unknown as string[]))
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
      .given('a node', () => createNode())

      .when('a plain array with holes and undefined is assigned', node => {
        // eslint-disable-next-line no-sparse-arrays
        const values = ['a', , undefined, 'b'] as unknown as string[];

        edit(node, () => {
          node['@type'] = new Set(['Person']);
          node['name'] = values;
        });

        return values;
      })

      .then('should copy without holes and undefined', node => expect(node['name']).toEqual(['a', 'b']))
      .and('should not be the assigned array', (node, values) => expect(node['name']).not.toBe(values))
      // eslint-disable-next-line no-sparse-arrays
      .and('should not modify the assigned array', (_, values) => expect(values).toEqual(['a', , undefined, 'b']));
  },
  facility
);

scenario(
  'NodeImpl with detached custom array having holes',
  bdd => {
    bdd
      .given('a node with a custom property', () =>
        createCheckpointedNode(node => {
          node['@type'] = new Set(['Person']);
          node['name'] = ['John', 'Doe'];
        })
      )

      .when('a hole is added and the array is replaced', node => {
        let detached: string[] | undefined;

        edit(node, () => {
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
      .and('should attach the new array', node => expect(node['name']).toEqual(['Mary']))
      .and('should restore the detached array', (node, detached) => {
        nodeCommit(node, UndoableSymbol.restore);

        expect(node['name']).toBe(detached);
        expect(node['name']).toEqual(['John', 'Doe']);
      });
  },
  facility
);

scenario(
  'NodeImpl setter is atomic',
  bdd => {
    bdd
      .given('a node with "hasPart"', () =>
        createCheckpointedNode(node => {
          node.hasPart = new Set<NodeIdentifier>(['_:b']);
        })
      )

      .when('"hasPart" is set to invalid values and the error is caught', node => {
        let error: unknown;

        edit(node, () => {
          error = captureError(() => (node.hasPart = new Set(['_:c', 'invalid'] as NodeIdentifier[])));
        });

        return error;
      })

      .then('setter should throw', (_, error) => expect(error).toBeInstanceOf(Error))
      .and('should not change "hasPart"', node => expect(Array.from(node.hasPart ?? [])).toEqual(['_:b']))
      .and('should not notify the owner', node => expect(takeLinkChanges(node)).toEqual({ added: [], deleted: [] }))

      .when('"hasPart" references itself', node =>
        captureError(() => edit(node, () => (node.hasPart = new Set<NodeIdentifier>(['_:c', '_:a']))))
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty(
          'message',
          '"hasPart" property must not contains "@id" or "identifier" of this node'
        )
      )
      .and('should not change "hasPart"', node => expect(Array.from(node.hasPart ?? [])).toEqual(['_:b']))
      .and('should not notify the owner', node => expect(takeLinkChanges(node)).toEqual({ added: [], deleted: [] }));
  },
  facility
);

scenario(
  'NodeImpl empty containers',
  bdd => {
    bdd
      .given('a node with "hasPart" and custom property', () =>
        createCheckpointedNode(node => {
          node.hasPart = new Set<NodeIdentifier>(['_:b']);
          node['name'] = ['John Doe'];
        })
      )

      .when('containers are emptied', node => {
        let hasPartInEditor: Set<NodeIdentifier> | undefined;

        edit(node, () => {
          node.hasPart?.clear();
          (node['name'] as string[]).length = 0;

          hasPartInEditor = node.hasPart;
        });

        return hasPartInEditor;
      })

      .then('should keep the empty "hasPart" before housekeep', (_, hasPartInEditor) =>
        expect(hasPartInEditor?.size).toBe(0)
      )
      .and('should remove "hasPart"', node => expect(node.hasPart).toBeUndefined())
      .and('should remove custom property', node => expect('name' in node).toBe(false))
      .and('should not be in own keys', node => expect(Object.keys(node)).toEqual(['@id', '@type']))

      .when('the held empty "hasPart" is modified', (node, hasPartInEditor) => {
        edit(node, () => hasPartInEditor?.add('_:c'));

        return hasPartInEditor;
      })

      .then('should make "hasPart" present again', (node, hasPartInEditor) => {
        expect(node.hasPart).toBe(hasPartInEditor);
        expect(Array.from(node.hasPart ?? [])).toEqual(['_:c']);
      });
  },
  facility
);

scenario(
  'NodeImpl optional set created lazily',
  bdd => {
    bdd
      .given('a node', () => createNode())

      .when('"hasPart" is created lazily', node => {
        let hasPartInEditor: Set<NodeIdentifier> | undefined;

        edit(node, () => {
          node.hasPart ??= new Set();
          hasPartInEditor = node.hasPart;
          hasPartInEditor.add('_:b');
        });

        return hasPartInEditor;
      })

      .then('should attach a copy', (node, hasPartInEditor) => expect(node.hasPart).toBe(hasPartInEditor))
      .and('should add', node => expect(Array.from(node.hasPart ?? [])).toEqual(['_:b']))
      .and('should notify the owner', node =>
        expect(takeLinkChanges(node)).toEqual({ added: [['hasPart', '_:b']], deleted: [] })
      )

      .when('"hasPart" is set to an empty set', node => {
        takeLinkChanges(node);

        edit(node, () => {
          node.hasPart = new Set();
        });
      })

      .then('should be absent after housekeep', node => {
        expect(node.hasPart).toBeUndefined();
        expect('hasPart' in node).toBe(false);
      })
      .and('should notify the owner', node =>
        expect(takeLinkChanges(node)).toEqual({ added: [], deleted: [['hasPart', '_:b']] })
      );
  },
  facility
);

scenario(
  'NodeImpl commit',
  bdd => {
    bdd
      .given('a node checkpointed', () =>
        createCheckpointedNode(node => {
          node['@type'] = new Set(['Person']);
          node['name'] = ['John Doe'];
          node.temporal = '1970-01-01T00:00:00.000Z';
        })
      )

      .when('the node is modified and restored', node => {
        edit(node, () => {
          node['@type'].add('Employee');
          (node['name'] as string[]).push('Johnny');
          node['title'] = ['Engineer'];
          node.isPartOf = new Set<NodeIdentifier>(['_:b']);
          node.temporal = undefined;
        });

        nodeCommit(node, UndoableSymbol.restore);
      })

      .then('should restore "@type"', node => expect(Array.from(node['@type'])).toEqual(['Person']))
      .and('should restore custom property', node => {
        expect(Array.from(node['name'] as string[])).toEqual(['John Doe']);
        expect('title' in node).toBe(false);
      })
      .and('should restore "isPartOf"', node => expect(node.isPartOf).toBeUndefined())
      .and('should restore "temporal"', node => expect(node.temporal).toBe('1970-01-01T00:00:00.000Z'))

      .when('the node is modified and checkpointed', node => {
        edit(node, () => {
          node['@type'].add('Employee');
          node.isPartOf = new Set<NodeIdentifier>(['_:b']);
        });

        nodeCommit(node, UndoableSymbol.checkpoint);
        nodeCommit(node, UndoableSymbol.restore);
      })

      .then('should keep checkpointed values', node => {
        expect(Array.from(node['@type'])).toEqual(['Person', 'Employee']);
        expect(Array.from(node.isPartOf ?? [])).toEqual(['_:b']);
      });
  },
  facility
);

scenario(
  'NodeImpl failed edit',
  bdd => {
    bdd
      .given('a node checkpointed', () =>
        createCheckpointedNode(node => {
          node['@type'] = new Set(['Person']);
          node.hasPart = new Set<NodeIdentifier>(['_:b']);
          node['name'] = ['John Doe'];
          node.temporal = '1970-01-01T00:00:00.000Z';
        })
      )

      .when('the editor throws', node =>
        captureError(() =>
          edit(node, () => {
            node['@type'].add('Employee');
            node.hasPart = new Set<NodeIdentifier>(['_:c']);
            (node['name'] as string[])[0] = 'Mary Doe';
            node.temporal = undefined;

            throw new Error('Artificial error');
          })
        )
      )

      .then('should throw', (_, error) => expect(error).toHaveProperty('message', 'Artificial error'))
      .and('should keep changes made before the error', node => {
        expect(Array.from(node['@type'])).toEqual(['Person', 'Employee']);
        expect(Array.from(node.hasPart ?? [])).toEqual(['_:c']);
        expect(Array.from(node['name'] as string[])).toEqual(['Mary Doe']);
        expect(node.temporal).toBeUndefined();
      })
      .and('should restore to the last checkpoint', node => {
        nodeCommit(node, UndoableSymbol.restore);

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
      .given('a node with two custom properties checkpointed', () =>
        createCheckpointedNode(node => {
          node['alternateName'] = ['Johnny'];
          node['name'] = ['John Doe'];
        })
      )

      .when('the properties are switched', node =>
        edit(node, () => {
          const alternateName = node['alternateName'];
          const name = node['name'];

          node['alternateName'] = name;
          node['name'] = alternateName;
        })
      )

      .then('should switch', node => {
        expect(Array.from(node['alternateName'] as string[])).toEqual(['John Doe']);
        expect(Array.from(node['name'] as string[])).toEqual(['Johnny']);
      })

      .when('the properties are switched and restored', node => {
        edit(node, () => {
          const alternateName = node['alternateName'];
          const name = node['name'];

          node['alternateName'] = name;
          node['name'] = alternateName;
        });

        nodeCommit(node, UndoableSymbol.restore);
      })

      .then('should restore', node => {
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
      .given('a node with "hasPart" and "isPartOf" checkpointed', () =>
        createCheckpointedNode(node => {
          node.hasPart = new Set<NodeIdentifier>(['_:b']);
          node.isPartOf = new Set<NodeIdentifier>(['_:c']);
        })
      )

      .when('the properties are switched', node =>
        edit(node, () => {
          const { hasPart, isPartOf } = node;

          node.hasPart = isPartOf;
          node.isPartOf = hasPart;
        })
      )

      .then('should switch', node => {
        expect(Array.from(node.hasPart ?? [])).toEqual(['_:c']);
        expect(Array.from(node.isPartOf ?? [])).toEqual(['_:b']);
      })
      .and('should notify the owner', node =>
        expect(takeLinkChanges(node)).toEqual({
          added: [
            ['hasPart', '_:c'],
            ['isPartOf', '_:b']
          ],
          deleted: [
            ['hasPart', '_:b'],
            ['isPartOf', '_:c']
          ]
        })
      )

      .when('the properties are switched and restored', node => {
        edit(node, () => {
          const { hasPart, isPartOf } = node;

          node.hasPart = isPartOf;
          node.isPartOf = hasPart;
        });

        nodeCommit(node, UndoableSymbol.restore);
      })

      .then('should restore', node => {
        expect(Array.from(node.hasPart ?? [])).toEqual(['_:b']);
        expect(Array.from(node.isPartOf ?? [])).toEqual(['_:c']);
      });
  },
  facility
);

/** Creates a node with "identifier" of "urn:a:1" and "urn:a:2", checkpointed. */
function createNodeWithIdentifier(): NodeImpl {
  return createCheckpointedNode(node => {
    node.identifier = new Set<NodeIdentifier>(['urn:a:1', 'urn:a:2']);
  });
}

scenario(
  'NodeImpl notifying the owner on in-place changes of set properties',
  bdd => {
    bdd
      .given('a node with "identifier" checkpointed', createNodeWithIdentifier)

      .when.oneOf([
        [
          '"hasPart", "identifier" and "isPartOf" are modified in-place',
          node =>
            edit(node, () => {
              node.hasPart = new Set();
              node.hasPart?.add('_:b');
              node.identifier?.add('urn:a:3');
              node.identifier?.add('urn:a:3');
              node.identifier?.delete('urn:a:1');
              node.identifier?.delete('urn:a:9');
              node.isPartOf = new Set();
              node.isPartOf?.add('_:c');
              node.isPartOf?.clear();
            })
        ]
      ])

      .then('should notify the owner of every effective change', node =>
        expect(takeLinkChanges(node)).toEqual({
          added: [
            ['hasPart', '_:b'],
            ['identifier', 'urn:a:3'],
            ['isPartOf', '_:c']
          ],
          deleted: [
            ['identifier', 'urn:a:1'],
            ['isPartOf', '_:c']
          ]
        })
      )
      .and('should pass the node to the owner', node => {
        const { onAdd, onDelete } = ownerOf(node);

        expect(onAdd.mock.calls.every(({ arguments: [target] }) => target === node)).toBe(true);
        expect(onDelete.mock.calls.every(({ arguments: [target] }) => target === node)).toBe(true);
      });
  },
  facility
);

scenario(
  'NodeImpl not notifying the owner on unchanged set properties',
  bdd => {
    bdd
      .given('a node with "identifier" checkpointed', createNodeWithIdentifier)

      .when.oneOf([
        [
          '"identifier" is set to itself',
          node =>
            edit(node, () => {
              const { identifier } = node;

              node.identifier = identifier;
            })
        ],
        ['absent "hasPart" is set to undefined', node => edit(node, () => (node.hasPart = undefined))],
        ['absent "hasPart" is removed', node => edit(node, () => delete node.hasPart)],
        [
          '"identifier" is set to a set of same values',
          node => edit(node, () => (node.identifier = new Set<NodeIdentifier>(['urn:a:2', 'urn:a:1'])))
        ]
      ])

      .then('should not notify the owner', node => expect(takeLinkChanges(node)).toEqual({ added: [], deleted: [] }))
      .and('should keep values', node =>
        expect(Array.from(node.identifier ?? []).sort()).toEqual(['urn:a:1', 'urn:a:2'])
      );
  },
  facility
);

scenario(
  'NodeImpl replacing set property while holding the original set',
  bdd => {
    bdd
      .given('a node with "identifier" checkpointed', createNodeWithIdentifier)

      .when('"identifier" is replaced', node => {
        let original: ReadonlySet<NodeIdentifier> | undefined;

        edit(node, () => {
          original = node.identifier;
          node.identifier = new Set<NodeIdentifier>(['urn:a:2', 'urn:a:3']);
        });

        return original;
      })

      .then('should keep values of the original set', (_, original) =>
        expect(Array.from(original ?? [])).toEqual(['urn:a:1', 'urn:a:2'])
      )
      .and('should replace', node => expect(Array.from(node.identifier ?? [])).toEqual(['urn:a:2', 'urn:a:3']))
      .and('should notify the owner of net changes against the original values', node =>
        expect(takeLinkChanges(node)).toEqual({
          added: [['identifier', 'urn:a:3']],
          deleted: [['identifier', 'urn:a:1']]
        })
      );
  },
  facility
);

scenario(
  'NodeImpl removing set property while holding the original set',
  bdd => {
    bdd
      .given('a node with "identifier" checkpointed', createNodeWithIdentifier)

      .when.oneOf<ReadonlySet<NodeIdentifier> | undefined>([
        [
          '"identifier" is set to undefined',
          node => {
            let original: ReadonlySet<NodeIdentifier> | undefined;

            edit(node, () => {
              original = node.identifier;
              node.identifier = undefined;
            });

            return original;
          }
        ],
        [
          '"identifier" is deleted',
          node => {
            let original: ReadonlySet<NodeIdentifier> | undefined;

            edit(node, () => {
              original = node.identifier;
              delete node.identifier;
            });

            return original;
          }
        ]
      ])

      .then('should keep values of the original set', (_, original) =>
        expect(Array.from(original ?? [])).toEqual(['urn:a:1', 'urn:a:2'])
      )
      .and('should remove', node => {
        expect(node.identifier).toBeUndefined();
        expect('identifier' in node).toBe(false);
      })
      .and('should notify the owner', node =>
        expect(takeLinkChanges(node)).toEqual({
          added: [],
          deleted: [
            ['identifier', 'urn:a:1'],
            ['identifier', 'urn:a:2']
          ]
        })
      )
      .and('should be restorable', (node, original) => {
        nodeCommit(node, UndoableSymbol.restore);

        expect(node.identifier).toBe(original);
        expect(Array.from(node.identifier ?? [])).toEqual(['urn:a:1', 'urn:a:2']);
      });
  },
  facility
);

scenario(
  'NodeImpl modifying detached set property',
  bdd => {
    bdd
      .given('a node with "identifier" checkpointed', createNodeWithIdentifier)

      .when('the original set is modified before and after it is replaced', node => {
        const original = node.identifier as Set<NodeIdentifier>;

        edit(node, () => {
          original.add('urn:a:4');
          node.identifier = new Set<NodeIdentifier>(['urn:a:3']);
          original.add('urn:a:5');
        });

        return original;
      })

      .then('should not affect the node', node => expect(Array.from(node.identifier ?? [])).toEqual(['urn:a:3']))
      .and('should modify the detached set', (_, original) =>
        expect(Array.from(original)).toEqual(['urn:a:1', 'urn:a:2', 'urn:a:4', 'urn:a:5'])
      )
      .and('should call beforeWrite() for writes to the detached set', node =>
        expect(ownerOf(node).beforeWrite.mock.callCount()).toBe(3)
      )
      .and('should only notify the owner of changes made while attached', node =>
        expect(takeLinkChanges(node)).toEqual({
          added: [
            ['identifier', 'urn:a:4'],
            ['identifier', 'urn:a:3']
          ],
          deleted: [
            ['identifier', 'urn:a:1'],
            ['identifier', 'urn:a:2'],
            ['identifier', 'urn:a:4']
          ]
        })
      )
      .and('should reject writes to the detached set when the owner rejects writes', (_, original) =>
        expect(() => original.add('urn:a:6')).toThrow('Node is not writable')
      )

      .when('restored', (node, original) => {
        nodeCommit(node, UndoableSymbol.restore);

        return original;
      })

      .then('should restore', (node, original) => {
        expect(node.identifier).toBe(original);
        expect(Array.from(node.identifier ?? [])).toEqual(['urn:a:1', 'urn:a:2']);
      });
  },
  facility
);

scenario(
  'NodeImpl replacing set property multiple times',
  bdd => {
    bdd
      .given('a node with "identifier" checkpointed', createNodeWithIdentifier)

      .when('replaced, modified in-place, and replaced again', node =>
        edit(node, () => {
          node.identifier = new Set<NodeIdentifier>(['urn:a:3']);
          (node.identifier as Set<NodeIdentifier>).add('urn:a:4');
          node.identifier = new Set<NodeIdentifier>([...(node.identifier ?? []), 'urn:a:1']);
        })
      )

      .then('should replace', node =>
        expect(Array.from(node.identifier ?? [])).toEqual(['urn:a:3', 'urn:a:4', 'urn:a:1'])
      )
      .and('should notify the owner of every change', node =>
        expect(takeLinkChanges(node)).toEqual({
          added: [
            ['identifier', 'urn:a:3'],
            ['identifier', 'urn:a:4'],
            ['identifier', 'urn:a:1']
          ],
          deleted: [
            ['identifier', 'urn:a:1'],
            ['identifier', 'urn:a:2']
          ]
        })
      )

      .when('checkpointed, then replaced and restored', node => {
        nodeCommit(node, UndoableSymbol.checkpoint);

        edit(node, () => {
          node.identifier = new Set<NodeIdentifier>(['urn:a:9']);
        });

        nodeCommit(node, UndoableSymbol.restore);
      })

      .then('should restore to the last checkpoint', node =>
        expect(Array.from(node.identifier ?? [])).toEqual(['urn:a:3', 'urn:a:4', 'urn:a:1'])
      );
  },
  facility
);

scenario(
  'NodeImpl "temporal" must be an ISO timestamp',
  bdd => {
    bdd
      .given('a node with "temporal"', () =>
        createCheckpointedNode(node => {
          node.temporal = '1970-01-01T00:00:00.000Z';
        })
      )

      .when('"temporal" is set to a Date', node =>
        captureError(() =>
          edit(node, () => {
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
        captureError(() => edit(node, () => (node.temporal = '1970-01-02')))
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty('message', '"temporal" must be an ISO timestamp')
      )
      .and('should not change', node => expect(node.temporal).toBe('1970-01-01T00:00:00.000Z'))

      .when('"temporal" is set to an ISO timestamp with offset', node =>
        edit(node, () => (node.temporal = '1970-01-02T08:00:00+08:00'))
      )

      .then('should change', node => expect(node.temporal).toBe('1970-01-02T08:00:00+08:00'))

      .when('"temporal" is set to undefined', node => edit(node, () => (node.temporal = undefined)))

      .then('should remove', node => expect('temporal' in node).toBe(false));
  },
  facility
);

scenario(
  'NodeImpl parts modified by friends',
  bdd => {
    bdd
      .given('a node locked by the owner', () => createNode())

      .when('addPart() is called', node => nodeAddPart(node, 'hasPart', '_:b'))

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should add to "hasPart"', node => expect(Array.from(node.hasPart ?? [])).toEqual(['_:b']))
      .and('should not call the owner', node => {
        expect(ownerOf(node).beforeWrite.mock.callCount()).toBe(0);
        expect(takeLinkChanges(node)).toEqual({ added: [], deleted: [] });
      })

      .when('addPart() is called with an existing identifier', node => nodeAddPart(node, 'hasPart', '_:b'))

      .then('should return false', (_, result) => expect(result).toBe(false))

      .when('deletePart() is called', node => nodeDeletePart(node, 'hasPart', '_:b'))

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should keep empty "hasPart" before housekeep', node => expect(node.hasPart?.size).toBe(0))
      .and('should remove "hasPart" after housekeep', node => {
        nodeHousekeep(node);

        expect(node.hasPart).toBeUndefined();
      })
      .and('should not call the owner', node => {
        expect(ownerOf(node).beforeWrite.mock.callCount()).toBe(0);
        expect(takeLinkChanges(node)).toEqual({ added: [], deleted: [] });
      })

      .when('deletePart() is called with a missing identifier', node => nodeDeletePart(node, 'isPartOf', '_:b'))

      .then('should return false', (_, result) => expect(result).toBe(false))

      .when('addPart() is called and restored', node => {
        nodeAddPart(node, 'isPartOf', '_:c');
        nodeCommit(node, UndoableSymbol.checkpoint);
        nodeAddPart(node, 'isPartOf', '_:d');
        nodeCommit(node, UndoableSymbol.restore);
      })

      .then('should restore to the last checkpoint', node => expect(Array.from(node.isPartOf ?? [])).toEqual(['_:c']));
  },
  facility
);

scenario(
  'NodeImpl "@context"',
  bdd => {
    bdd
      .given('a node', () => createNode())

      .when('"@context" is read', node => node['@context'])

      .then('should be undefined', (_, value) => expect(value).toBeUndefined())
      .and('should not be an own property', node => expect('@context' in node).toBe(false))

      .when('"@context" is set', node =>
        captureError(() =>
          edit(node, () => {
            // @ts-expect-error "@context" is read-only.
            node['@context'] = 'https://schema.org';
          })
        )
      )

      .then('should throw', (_, error) =>
        expect(error).toHaveProperty('message', 'Property "@context" is not supported')
      )

      .when('"@context" is set to undefined', node =>
        captureError(() =>
          edit(node, () => {
            // @ts-expect-error "@context" is read-only.
            node['@context'] = undefined;
          })
        )
      )

      .then('should not throw', (_, error) => expect(error).toBeUndefined())
      .and('should not be an own property', node => expect('@context' in node).toBe(false));
  },
  facility
);

scenario(
  'NodeImpl with "@id" in "identifier"',
  bdd => {
    bdd
      .given('a node', () => createNode('_:person'))

      .when.oneOf([
        [
          '"identifier" is set with its "@id"',
          node =>
            captureError(() =>
              edit(node, () => (node.identifier = new Set<NodeIdentifier>(['urn:com-example:person', '_:person'])))
            )
        ],
        [
          'its "@id" is added to "identifier"',
          node =>
            captureError(() =>
              edit(node, () => {
                node.identifier = new Set();
                node.identifier?.add('_:person');
              })
            )
        ]
      ])

      .then('should throw immediately', (_, error) =>
        expect(error).toHaveProperty('message', 'Value of "@id" must not appear in the "identifier" property')
      )
      .and('should not add', node => expect(Array.from(node.identifier ?? [])).toEqual([]))
      .and('should not notify the owner of its "@id"', node =>
        expect(takeLinkChanges(node).added).not.toContainEqual(['identifier', '_:person'])
      );
  },
  facility
);

for (const key of ['hasPart', 'isPartOf'] as const) {
  scenario(
    `NodeImpl with "${key}"`,
    bdd => {
      bdd
        .given('a node with "identifier"', () =>
          createCheckpointedNode(node => {
            node['@type'] = new Set(['Person']);
            node.identifier = new Set<NodeIdentifier>(['urn:com-example:person']);
          }, '_:person')
        )

        .when(`"${key}" is set to contain its "@id"`, node =>
          captureError(() => edit(node, () => (node[key] = new Set<NodeIdentifier>(['_:other', '_:person']))))
        )

        .then('should throw immediately', (_, error) =>
          expect(error).toHaveProperty(
            'message',
            `"${key}" property must not contains "@id" or "identifier" of this node`
          )
        )
        .and(`should not change "${key}"`, node => expect(node[key]).toBeUndefined())

        .when(`its "@id" is added to "${key}"`, node =>
          captureError(() =>
            edit(node, () => {
              node[key] = new Set();
              node[key]?.add('_:person');
            })
          )
        )

        .then('should throw immediately', (_, error) =>
          expect(error).toHaveProperty(
            'message',
            `"${key}" property must not contains "@id" or "identifier" of this node`
          )
        )
        .and(`should not add to "${key}"`, node => expect(Array.from(node[key] ?? [])).toEqual([]))

        .when(`"${key}" is set to contain its "identifier"`, node =>
          captureError(() => edit(node, () => (node[key] = new Set<NodeIdentifier>(['urn:com-example:person']))))
        )

        .then('should not throw immediately', (_, error) => expect(error).toBeUndefined())
        .and('post-edit assertion should throw', node =>
          expect(() => assertNotSelfReferenced(node)).toThrow(
            `"${key}" property must not contains "@id" or "identifier" of this node`
          )
        )

        .when(`"${key}" is set to contain other nodes only`, node => {
          nodeCommit(node, UndoableSymbol.restore);

          return captureError(() =>
            edit(node, () => (node[key] = new Set<NodeIdentifier>(['_:other', 'urn:com-example:other'])))
          );
        })

        .then('should not throw', (_, error) => expect(error).toBeUndefined())
        .and('post-edit assertion should not throw', node => expect(() => assertNotSelfReferenced(node)).not.toThrow())
        .and(`should set "${key}"`, node =>
          expect(Array.from(node[key] ?? [])).toEqual(['_:other', 'urn:com-example:other'])
        );
    },
    facility
  );
}

scenario(
  'NodeImpl copies set values',
  bdd => {
    bdd
      .given('a new node and sets', () => ({
        atType: new Set(['Person']),
        hasPart: new Set<NodeIdentifier>(['_:child']),
        node: createNode()
      }))

      .when('the sets are assigned', ({ atType, hasPart, node }) =>
        edit(node, () => {
          node['@type'] = atType;
          node.hasPart = hasPart;
        })
      )

      .then('should copy "@type"', ({ atType, node }) => {
        expect(Array.from(node['@type'])).toEqual(['Person']);
        expect(node['@type']).not.toBe(atType);
      })
      .and('should copy "hasPart"', ({ hasPart, node }) => {
        expect(Array.from(node.hasPart ?? [])).toEqual(['_:child']);
        expect(node.hasPart).not.toBe(hasPart);
      })
      .and('should not be affected by the assigned set', ({ hasPart, node }) => {
        hasPart.add('_:other');

        expect(Array.from(node.hasPart ?? [])).toEqual(['_:child']);
      });
  },
  facility
);

scenario(
  'NodeImpl deleted',
  bdd => {
    bdd
      .given('a node checkpointed and its containers', () => {
        const node = createCheckpointedNode(node => {
          node['@type'] = new Set(['Person']);
          node.hasPart = new Set<NodeIdentifier>(['_:b']);
          node['name'] = ['John Doe'];
        });

        return { hasPart: node.hasPart as Set<NodeIdentifier>, name: node['name'] as string[], node };
      })

      .when('marked as deleted', ({ node }) => nodeMarkDeleted(node))

      .then('should be deleted', ({ node }) => expect(nodeIsDeleted(node)).toBe(true))
      .and('should throw on property access', ({ node }) => {
        expect(() => node['@id']).toThrow('Node "_:a" has been deleted');
        expect(() => node['@type']).toThrow('Node "_:a" has been deleted');
        expect(() => node['name']).toThrow('Node "_:a" has been deleted');
        expect(() => 'name' in node).toThrow('Node "_:a" has been deleted');
        expect(() => Object.keys(node)).toThrow('Node "_:a" has been deleted');
        expect(() => Object.getOwnPropertyDescriptor(node, 'name')).toThrow('Node "_:a" has been deleted');
      })
      .and('should throw on write', ({ node }) => {
        ownerOf(node).locked = false;

        expect(() => (node['name'] = ['Mary'])).toThrow('Node "_:a" has been deleted');
        expect(() => delete node['name']).toThrow('Node "_:a" has been deleted');
      })
      .and('should throw on write to containers held by userland', ({ hasPart, name, node }) => {
        ownerOf(node).locked = false;

        expect(() => hasPart.add('_:c')).toThrow('Node "_:a" has been deleted');
        expect(() => name.push('Mary')).toThrow('Node "_:a" has been deleted');
      })

      .when('restored', ({ node }) => nodeCommit(node, UndoableSymbol.restore))

      .then('should revive', ({ node }) => expect(nodeIsDeleted(node)).toBe(false))
      .and('should restore properties', ({ node }) => {
        expect(Array.from(node['@type'])).toEqual(['Person']);
        expect(Array.from(node.hasPart ?? [])).toEqual(['_:b']);
        expect(node['name']).toEqual(['John Doe']);
      })

      .when('marked as deleted and checkpointed', ({ node }) => {
        nodeMarkDeleted(node);
        nodeCommit(node, UndoableSymbol.checkpoint);
        nodeCommit(node, UndoableSymbol.restore);
      })

      .then('should stay deleted after restore', ({ node }) => expect(nodeIsDeleted(node)).toBe(true));
  },
  facility
);

scenario(
  'NodeImpl never checkpointed',
  bdd => {
    bdd
      .given('a new node', () => createNode())

      .when('modified and restored', node => {
        edit(node, () => {
          node['@type'] = new Set(['Person']);
          node.hasPart = new Set<NodeIdentifier>(['_:child']);
          node['name'] = ['John Doe'];
        });

        nodeCommit(node, UndoableSymbol.restore);
      })

      .then('should be marked as deleted', node => expect(nodeIsDeleted(node)).toBe(true))
      .and('should throw on property access', node => expect(() => node['@type']).toThrow('has been deleted'));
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
      .given('a node with "name"', () =>
        createCheckpointedNode(node => {
          node['@type'] = new Set(['Person']);
          node['name'] = ['John Doe'];
        })
      )

      .when.oneOf<{ changingArray: ReturnType<typeof createChangingArray>; error: unknown }>([
        [
          'set to an array whose element is a string on first read and an object after',
          node => {
            const changingArray = createChangingArray(['Johnny', {}]);

            return { changingArray, error: captureError(() => edit(node, () => (node['name'] = changingArray.array))) };
          }
        ],
        [
          'set to an array whose element can only be read once',
          node => {
            const changingArray = createChangingArray(['Johnny']);

            return { changingArray, error: captureError(() => edit(node, () => (node['name'] = changingArray.array))) };
          }
        ]
      ])

      .then('should not throw', (_, { error }) => expect(error).toBeUndefined())
      .and('should read the element once', (_, { changingArray }) => expect(changingArray.readCount).toBe(1))
      .and('should store the value of the first read', node => expect(node['name']).toEqual(['Johnny']));
  },
  facility
);
