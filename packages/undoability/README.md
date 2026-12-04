# undoability

Container objects that are similar to what we have today, but can be be restored to previous checkpoints.

## Requirements

- Performance must be of same linearity as native clone
- Memory must be at most ~2x in theory without frequent `malloc()`/`free()`
- Values to be restored to an earlier checkpoint

### Non-goals

- 1 level deep only: nested values should not be considered
- 1 restore point only: multiple restore points should not be considered

## Prior arts

### Clone

Clone is easy to implement and has lowest learning curve. However, it puts pressure on both CPU and memory.

```ts
const set = new Set([1, 2]);
const next = new Set(set); // Clone

next.add(3);
```

### Clean read system

> tl;dr similar to `Immer.produce` and other systems.

```ts
const set = new MySet([1, 2]);
const draft = set.draft();

draft.add(3);

assert.deepEqual(Array.from(set), [1, 2]); // Clean read
assert.deepEqual(Array.from(draft), [1, 2, 3]); // Dirty read

draft.commit();

assert.deepEqual(Array.from(set), [1, 2, 3]); // Read committed value
```

Clean read is great for consistent systems. However, on the syntax side (number of line of code and learning new `commit` function), it pose a challenge.

JavaScript is naturally a dirty read system, we are following its paradigm.

## Parallel universe

### Ignore ordering of keys/values

> tl;dr ignore value order of `Set` and key order of `object` and `[]`. The value order of `[]` is kept.

```ts
const set = new MySet();

set.add(1);
set.add(2);
set.delete(1);
set.add(1);

assert.deepEqual(Array.from(set), [2, 1]); // Order are kept
```

One of the most expensive thing in the code is to keep the key orders. JavaScript do not have a direct way (such as `insert`/`splice`) to modify the key/value order. For parity with `Array.from()` (value order) or `Reflect.ownKeys()` (key order), we need to rebuild the object up to the point the order has changed, and mostly rebuild from ground up. This is expensive.

If we ignore the ordering of keys/values, it could reduce the code and notably improve performance.

However, this could break some libraries that expect the key orders to be kept.

## Roadmap

### `twins()` function

Returns a reference-different but contentful-equal object in `O(1)` by sharing internal states.

This is a feature mainly for system which prefer equality checks.
