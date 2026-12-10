Today, we have 3 entrypoints to change something in the system:

- Property setter on the node
  - Will run immediate/fail-fast assertions
- `upsert()` completed
  - Will run some assertions, mostly "assert knowledge locally to this node, but could be temporal thus not fit immediate/fail-fast", such as @type not empty
- `edit()` completed
  - Will run assertions related to the whole graph, we assume tests above already passed, such as "missing referencing node"

I learnt some lessons. Tomorrow, I want to tweak the model:

- We don't have `upsert()`, assertion at that level will move to `edit()`
- We only have "property setter" and `edit()`
- Inside `edit()`:
   - All nodes are open to edit inside the transactor, regardless where the node instance is queried (see below)
   - `insertNode()` function, when called, will immediately insert the node in the graph
   - `deleteNode()` function, when called, will immediately delete the node from the graph
   - Once the `edit()` finished, assertion rules are run and all nodes are locked again
      - If assertion rules fail, same as today, the whole graph will restore to "last known good" state, and this is not preventable
   - Node instances are free to carry across `edit()` border (given `edit()` succeeded)
      - Node queried before `edit()`, carried inside `edit()` and modified
      - Node queried during `edit()`, carried outside `edit()` for property getter
      - Node carried across 2 `edit()`
      - Node queried before `edit()`, deleted inside `edit()`, should throw on any property access
      - Node queried before `edit()`, deleted inside `edit()`, then reinserted in same or different `edit()`
         - The original node should throw on any property access (say it is deleted)
         - If `edit()` failed, the node access must be revived, all properties should be restored
         - I am not exactly sure about "throw on property access and revive", if this is proven difficult or introduce large number of code, leave the node instance accessible but data staled

This model may help simplifying userland syntax. And they can do "arithmetic across nodes/edits".

In today's model, I am worry user would query a node instance and keep it for very long time (crossing `edit()`, e.g. node queried inside `edit()` will be used outside of `edit()`, etc.)

Same as today's model, try-catch property setter means the user is eager to fix the problem. Failing `edit()` will auto restore regard whether inside try-catch or not. The restore is not preventable.

Golden stories below, I should separate each of them into separate story. Please cement them in tests if you think it's right. Maybe build a new `Graph.second.golden.ts` and put things there. Look at my `Graph.golden.ts` for formatting. Also, will be great to borrow `captureError` from `Graph.test.ts` to simplify some code.

```ts
type Person = Node & {
  name: string[];
};

graph.edit(({ deleteNode, insertNode }) => {
  const conversation = insertNode('_:conversation'); // Automatically inserted if ID is unique, otherwise, throw.

  conversation['@type'] = 'Conversation';

  const message1 = insertNode('_:message-1');

  message1.isPartOf = new Set();

  // Auto-inversed immediately after push().
  message1.isPartOf.push('_:conversation');

  assert.deepEqual(Array.from(conversation.hasPart!), ['_:message-1']);

  // The following line will queue a pending auto-inverse.
  // Node need to have a way to queue a pending auto-inverse to graph. I think this is better than graph watching node changes (but I could be wrong.)
  conversation.hasPart.push('_:message-2');

  // Auto-inversed after insertNode() as there is a pending auto-inverse.
  const message2 = insertNode('_:message-2');

  assert.deepEqual(Array.from(message2.isPartOf!), ['_:conversation']);

  try {
    message2.someValue = function invalid() {}; // Would throw immediately.
  } catch {
  }

  assert.equal('someValue' in message2, false); // Did not assign bad value because assertion failed immediately.

  message2.someOtherValue = [];

  try {
    message2.someOtherValue.push(function invalid() {}); // Would throw immediately.
  } catch {
  }

  assert.equal(message2.someOtherValue.length === 0); // Did not push().

  message2.someSparseValue = [, 1];

  // Conflicting alias, does not fail immediately.
  // The idea:
  // - For conflicts that need to check across multiple nodes, we fail after this function ended.
  //    - Such as missing referencing node. The check need to look for another node in the system.
  // - For conflicts that may be local to the node, but also could be temporal, we fail after this function ended.
  //    - Such as @type property is initially empty, but filled shortly afterward, so this is temporal.
  // - For conflicts that can be fail-fast, such as invalid property value, we fail immediately. Need to look out for legit "should fail later" cases.
  //    - Such as identifier.includes(@id), because @id is permanent, adding a conflicting identifier is never temporal.
  message2.identifier = ['_:message-1'];

  try {
    message2.identifier = ['_:message-2']; // Throw immediately.
  } catch {
  }

  // User may do another query (dirty read).
  const anotherMessage1 = graph.queryByIdentifier('_:message-1');

  // Should be same instance.
  assert.equal(anotherMessage1, message1);
});

// All custom property array values are compacted to dense array on edit() finish.
// Need to be efficient, if the array is known to be dense, but no operation that would make the array sparse (e.g. delete[0]), then don't run compaction.
assert.deepEqual(graph.queryByIdentifier('_:message-2')!.someSparseValue, [1]);

let runUntilHere = false;

try {
  graph.edit(({ insertNode }) => {
    // Should not throw immediately, just queued a pending auto-inverse.
    graph.queryByIdentifier('_:message-2')!.isPartOf.add('_:another-conversation');

    insertNode('_:message-3')['@type'] = 'Message'; // Add something legit to the graph.

    runUntilHere = true;
  });

  // End of edit() should throw.
  assert.fail();
} catch (error) {
  assert.equal(runUntilHere, true); // Run up to the end of edit().
  assert.equal(error instanceof Error, true); // Throw because have a pending auto-inverse not resolved, i.e. missing referencing node _:another-conversation.

  // Note: there may be other ways to have missing referencing node, so maybe looking at "pendingAutoInverse.length" > 0 is not enough. I am not sure.

  assert.equal(graph.queryByIdentifier('_:message-3'), undefined); // Whole graph is restored to last known good state, _:message-3 was never there.
}

graph.edit(({ insertNode }) => {
  // Auto-inversing in effect when assigning `undefined` to `hasPart`.
  graph.queryByIdentifier('_:conversation')!.hasPart = undefined;

  // Child node has their `isPartOf` cleared out.
  // We could leave `isPartOf` an empty array than undefined, than after edit(), we remove `isPartOf` (make it absent).
  // Or else, we could remove `isPartOf` immediately, either way works for me.
  assert.equal(Array.from(graph.queryByIdentifier('_:message-1')!.isPartOf ?? []).length, 0);
});

graph.edit(({ deleteNode, insertNode }) => {
  // Auto-inversing.
  graph.queryByIdentifier('_:conversation')!.hasPart = ['_:message-1'];

  assert.deepEqual(Array.from(graph.queryByIdentifier('_:message-1')!.isPartOf]), ['_:conversation']); // Auto-inversed.

  // When a child node is deleted, the auto-inversing will remove it from parent node, vice versa for deleting parent node.
  assert.equal(deleteNode('_:message-1'), true); // Returns true.
  assert.equal(deleteNode('_:message-1'), false); // Returns false, node not exist.

  assert.deepEqual(Array.from(graph.queryByIdentifier('_:conversation')!.hasPart]), []); // Auto-inversed and removed _:message-1.
});
```

This is considered a new major version, feel free to break existing APIs and behaviors.

Consider rewriting `Graph` and `NodeImpl` or making very heavy changes that would result large number of code churn. I think with the help of other established classes (`JournaledSet`, `CustomPropertyArray`, etc.), rewriting them should be easy.

Look at benchmark. Try to keep time complexity the same, let me know otherwise, we can work together. Also consider add more benchmarks as needed.
