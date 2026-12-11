# Node reference

Today, custom property value only support boolean, number, and string.

Tomorrow, we also need to support node reference (by presenting a blank node). Blank node is a strict object `{ "@id": "_:message-1" }`, no other standard/custom properties are allowed on this (no @type) object. The referenced node (via @id, not identifier) must appear in the system to pass `edit()` assertions.

Golden stories below. Add all my golden stories to `Graph.nodeReference.golden.ts`.

## Simple

```ts
graph.edit(({ insertNode }) => {
  const person = insertNode('_:person-1')

  person['@type'] = 'Person';

  const message = insertNode('_:message-1');

  message['@type'] = 'Message';
  message.sender = [{ '@id': '_:person-1' }];

  // When edit() ends, make sure all referenced node exists.
});

assert.deepEqual(graph.queryByIdentifier('_:message-1')!.sender, [{ '@id': '_:person-1' }]);
```

## Cross reference

```ts
graph.edit(({ insertNode }) => {
  const person = insertNode('_:person-1')

  person['@type'] = 'Person';
  person.subjectOf = [{ '@id': '_:message-1' }]; // Will check existence of _:message-1 on edit() end.

  const message = insertNode('_:message-1');

  message['@type'] = 'Message';
  message.sender = [{ '@id': '_:person-1' }]; // Cross reference is fine.
});

assert.deepEqual(graph.queryByIdentifier('_:message-1')!.sender, [{ '@id': '_:person-1' }]);
assert.deepEqual(graph.queryByIdentifier('_:person-1')!.subjectOf, [{ '@id': '_:message-1' }]);
```

## Non-existent node

```ts
try {
  graph.edit(({ insertNode }) => {
    const message = insertNode('_:message-1');

    message['@type'] = 'Message';
    message.sender = [{ '@id': '_:person-1' }];
  });
} catch {
  // When edit() ends, since no nodes with @id _:person-1 exists in the system, will throw.
  // The error message should indicate what nodes (_:message-1) is referencing a non-existent node (_:person-1).
}
```

## Mixing of custom property value type is allowed

```ts
graph.edit(({ insertNode }) => {
  const person = insertNode('_:person-1');

  person['@type'] = 'Person';

  const message = insertNode('_:message-1');

  message['@type'] = 'Message';
  message.sender = [{ '@id': '_:person-1' }, 'John Doe']; // Mixed value type is okay, as long as they are boolean, number, string, or blank node.
});
```

## Removing node reference will not auto-delete on another side

```ts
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

## Manual fix is required for `edit()` to succeed

```ts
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

## Throw on non-blank node

```ts
graph.edit(({ insertNode }) => {
  const person = insertNode('_:person-1');

  person['@type'] = 'Person';

  const message = insertNode('_:message-1');

  message['@type'] = 'Message';

  try {
    message.sender = [{ '@id': '_:person-1', '@type': 'Person' }];
  } catch {
    // Throw immediately because the content is not a blank node (should have no @type), boolean, number, nor string.
  }

  try {
    message.sender = [{ '@id': '_:person-1', name: ['John Doe'] }];
  } catch {
    // Throw immediately, should have no custom properties.
  }

  try {
    message.sender = [{ '@id': '_:person-1', hasPart: [] }];
  } catch {
    // Throw immediately, despite "hasPart" is empty.
  }

  try {
    message.sender = [{ identifier: new Set(['_:person-1']) }];
  } catch {
    // Throw immediately, not a blank node, cannot reference by alias, must be reference directly by @id.
  }
});
```

## Throw on self-reference

Similar to `hasPart`/`isPartOf`, reference the node itself throw immediately.

```ts
graph.edit(({ insertNode }) => {
  const person = insertNode('_:person-1');

  person['@type'] = 'Person';

  try {
    person.children = [{ '@id': '_:person-1' }];
  } catch {
    // Throw immediately, cannot reference the node itself.
  }
});
```
