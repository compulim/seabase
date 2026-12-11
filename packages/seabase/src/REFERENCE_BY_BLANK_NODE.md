Today, custom property value only support boolean, number, and string.

Tomorrow, we also need to support blank node. Blank node is a strict object `{ "@id": "_:message-1" }`, no other properties is allowed on this (no @type) object. Blank node means node reference. The referenced node must appear in the system to pass `edit()` assertions.

Golden story:

```
graph.edit(({ insertNode }) => {
  const person = insertNode('_:person-1')

  person['@type'] = 'Person';

  const message = insertNode('_:message-1');

  message['@type'] = 'Message';
  message.sender = [{ '@id': '_:person-1' }];

  // When edit() ends, make sure all referenced node exists.
});

assert.deepEqual(graph.queryByIdentifier('_:message-1'), [{ '@id': '_:person-1' }])
```

The following case will fail because non-existent node.

```
try {
  graph.edit(({ insertNode }) => {
    const message = insertNode('_:message-1');

    message['@type'] = 'Message';
    message.sender = [{ '@id': '_:person-1' }];
  });
} catch {
  // When edit() ends, since no node with @id _:person-1 exists in the system, will throw.
  // The error message should indicate what nodes (_:message-1) is referencing a non-existent node (_:person-1).
}
```

Mixing of custom property value type is allowed:

```
graph.edit(({ insertNode }) => {
  const person = insertNode('_:person-1');

  person['@type'] = 'Person';

  const message = insertNode('_:message-1');

  message['@type'] = 'Message';
  message.sender = [{ '@id': '_:person-1' }, 'John Doe']; // Mixed value type is okay, as long as they are boolean, number, string, or blank node.
});
```

Removing node reference will not auto-delete on another side:

```
graph.edit(({ insertNode }) => {
  const person = insertNode('_:person-1');

  person['@type'] = 'Person';

  const message = insertNode('_:message-1');

  message['@type'] = 'Message';
  message.sender = [{ '@id': '_:person-1' }];
});

try {
  graph.edit(({ deleteNode }) => {
    deleteNode('_:person-1');
  });
} catch {
  // edit() will fail because _:message-1 still reference to _:person-1. Unlike auto-inverse, this is not auto-fixed.
  // The error message should indicate what nodes (_:message-1) is referencing a non-existent node (_:person-1).
}

// Make sure this story is cheap. We might need to build a map to indicate which node depends on which. So we know when something is touched (_:person-1 in this case), which node (_:message-1) need to be re-asserted.
```

Manual fix is required for `edit()` to succeed:

```
graph.edit(({ insertNode }) => {
  const person = insertNode('_:person-1');

  person['@type'] = 'Person';

  const message = insertNode('_:message-1');

  message['@type'] = 'Message';
  message.sender = [{ '@id': '_:person-1' }];
});

graph.edit(({ deleteNode }) => {
  deleteNode('_:person-1');

  graph.queryByIdentifier('_:message-1')!.sender = undefined; // Manual fix, edit() will succeed.
});
```

Add my golden stories above to `Graph.nodeReference.golden.ts`.
