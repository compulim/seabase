`lastknowngood` provides checkpoint/restore feature for some data structures, such as `Map`, `Set`, and array.

# How to use?

## API

```ts
function checkpoint(target: CheckpointTarget): void;
function restore(target: CheckpointTarget): void;

class UnorderedSet extends Set {}
class OrderedSet extends Set {}

class UnorderedMap extends Map {}
class OrderedMap extends Map {}

class Array {}
```

For both `XXXSet` and `XXXMap`:

- Should extends from JavaScript native `Set` class
   - All functions from native class should be supported and work exactly the same
- Should work with `Set.prototype.add.call(new OrderedSet(), 1)`
   - AGENT: If it is too expensive to support (due to performance, ergonomics, etc.), let me know and do not support `Set.prototype`, we can document it

## General usage

```ts
import { checkpoint, restore, UnorderedSet } from 'lastknowngood';

const map = new UnorderedSet();

map.add(1);
map.add(2);

assert.equal(map.has(1), true); // Should work before checkpoint.
assert.equal(map.has(2), true);
assert.equal(Array.from(map.values()), [1, 2]);

checkpoint(map); // Should throw if the object is not from `lastknowngood` package.

assert.equal(map.has(1), true);
assert.equal(map.has(2), true);
assert.equal(map.has(3), false);
assert.equal(Array.from(map.values()), [1, 2]);

restore(map); // WHEN: `restore()` is called, nothing changed since last checkpoint.

assert.equal(map.has(1), true);
assert.equal(map.has(2), true);
assert.equal(map.has(3), false);
assert.equal(Array.from(map.values()), [1, 2]);

map.remove(2); // WHEN: remove(2) is called.

assert.equal(map.has(1), true);
assert.equal(map.has(2), false);
assert.equal(map.has(3), false);
assert.equal(Array.from(map.values()), [1]);

map.add(3); // WHEN: add(3) is called.

assert.equal(map.has(1), true);
assert.equal(map.has(2), false);
assert.equal(map.has(3), true);
assert.equal(Array.from(map.values()), [1, 3]);

restore(map); // WHEN: restore() is called.

assert.equal(map.has(1), true); // Should revert back to last checkpoint.
assert.equal(map.has(2), true);
assert.equal(map.has(3), false);
assert.equal(Array.from(map.values()).sort(), [1, 2]); // Doesn't care about order immediately after restore.
```

## Throw if checkpoint/restore target is not from `lastknowngood` package

```ts
import { checkpoint, restore } from 'lastknowngood';

checkpoint(new Map()); // Should throw TypeError.
restore(new Map()); // Should throw TypeError.
```

## Only one version is checkpointed

```ts
import { checkpoint, restore, UnorderedSet } from 'lastknowngood';

const set = new UnorderedSet();

set.add(1);
checkpoint(set);

set.add(2);
checkpoint(set);

set.add(3);
assert.equal(set.has(3), true);

restore(set);
assert.equal(set.has(1), true);
assert.equal(set.has(2), true);
assert.equal(set.has(3), false);

restore(set); // No-op.
assert.equal(set.has(1), true);
assert.equal(set.has(2), true); // 2 is still true because we only have 1 version of checkpoint
assert.equal(set.has(3), false);
```

## `OrderedXXX` vs. `UnorderedXXX`

There are 2 variants of `Map` and `Set`: ordered and unordered. It is about the iteration order of the following functions:

- `keys()`
- `values()`
- `[Symbol.iterator]`

Behaviors:

- Ordered: after restore, the iteration order will be restored as well (more costly)
- Unordered: after restore, the iteration order will not be kept (cheaper)
   - Outside of restore, it should not affect the iteration order, for example, after `add()`, the iteration order should be same as native `Map`/`Set`

AGENT: Either one implementation should be based on another implementation, or both are based on a base abstract class. Our codebase should be reasonably small.

## Array

> Array is always ordered. There is no unordered variant.

```ts
import { Array as LKGArray } from 'lastknowngood';

const array = new LKGArray<T>(); // Signature should be very similar to JavaScript `new Array<T>()`.

assert.equal(Array.isArray(array), true);
```

Will checkpoint all modifications, including but not limited to:

- Indexer: `array[0] = 1`, also support sparse array
- Stack/queue: `array.push(1)`, `array.unshift()`, etc.
- Length: `array.length = 3`

# Notes

- Userland may mix up different version of `lastknowngood` package in memory, however, the `checkpoint`/`restore` should work on all versions, i.e. use `Symbol.for('@compulim/lastknowngood/*')`
- AGENT: The implementation need to be cheap even when the content of the data structure is large
   - Cloning whole object is not acceptable
   - Journaling change is acceptable
   - Using write overlay is acceptable
   - Using `Proxy` is acceptable
- AGENT: Write golden stories (represents how userland would use the class) and unit tests (general comprehensive testing, should cover corner cases and compare to JS native functions)
- AGENT: Hot path is `checkpoint()`, cold path is `restore()`, however, restore need to be cheaper than `O(n)`, given `n` is the number of items in the object
- AGENT: Always run benchmark, baseline scenario is using `Object.freeze()` for checkpointing

# Addendum

## Revise how OrderedXXX and UnorderedXXX works

`OrderedXXX` doesn't work with `structuredClone` perfectly. In this addendum, we are listing out few options.

> AGENT: Implement option 2.

### Option 1: Restore init

Instead of having OrderedXXX and UnorderedXXX.

```ts
import { checkpoint, Map as LKGSet, restore } from 'lastknowngood';

const set = new Set();

set.add(1);
set.add(2);
checkpoint(set);

set.remove(1);
restore(set, { fixOrder: 'auto' | 'none' | 'strict' });

// auto = lazily fix order for set.values() or other instance methods, i.e. lazy as of today
// strict = eagerly fix order for everything including structuredClone, i.e. eager
// none = don't fix order even if someone call set.values()

// This option has no effect on Array. Use TypeScript overloading to hide the option for Array.
```

Downside, the user of the `LKGSet` need to know if their downstreamers use `values()` and `structuredClone`, or not.

### Option 2: One more class

```ts
import { checkpoint, StrictOrderedSet, restore } from 'lastknowngood';

const set = new StrictOrderedSet();

set.add(1);
set.add(2);
checkpoint(set);

set.remove(1);
restore(set); // Eagerly reorder.

assert.equal(Array.from(structuredClone(set)), [1, 2]); // Would fail on OrderedSet and UnorderedSet.
```

// `UnorderedSet`: Never reorder regardless call to `values()`
// `OrderedSet`: Lazily reorder, only works with members inside `OrderedSet`
// `StrictOrderedSet`: Eagerly reorder

> AGENT: Build golden stories around 3 different variants and show their differences. Link the test in the doc. Also benchmark them and put the number somewhere (strict ordered is X times slower than ordered, etc.)

## Initial values are checked-in

It doesn't make lot of sense if initial values can be restored to empty. Let's check-in all initial values.

```ts
import { checkpoint, restore, UnorderedSet } from 'lastknowngood';

const set = new UnorderedSet([1]);

assert.equal(set.has(1), true);

restore(set); // No-op, the initial values are in the checkpoint.
assert.equal(set.has(1), true);
```

## Add `lock`/`unlock`

Checkpoint/restore is nice. Another common pattern to pair with them is lock/unlock. This will complete the immutable story.

```ts
import { checkpoint, lock, restore, unlock, UnorderedSet } from 'lastknowngood';

const set = new UnorderedSet([1]); // Unlocked initially.

lock(set);
set.add(2); // Should throw, no modifications when the object is locked.
restore(set); // Should throw, restore would potentially made changes and it is forbidden when the object is locked.

unlock(set);
set.add(2); // [1, 2].
lock(set); // Should throw, there are unchecked changes.
```

### Why should `lock()` throw on unchecked changes?

In parallel universe, what-if `lock`/`unlock` is orthogonal to `checkpoint`/`restore`. There are a few ways these operatives can cross into each other:

- checkpoint -> lock -> restore -> unlock -> checkpoint -> lock -> restore -> unlock
- lock -> checkpoint -> unlock -> restore -> (... repeat ...)
- checkpoint -> unlock -> restore -> lock -> (... repeat ...)
- lock -> restore -> unlock -> checkpoint -> (... repeat ...)

Few patterns:

- lock -> restore: should throw because restore potentially make changes
- lock -> checkpoint: unusual
- unlock -> restore: correct
- unlock -> checkpoint: rare
- checkpoint -> lock: correct
- checkpoint -> unlock: correct, open for edit
- restore -> lock: correct
- restore -> unlock: rare, restore should be already unlocked

Given the usage pattern is uncommon, we prefer `lock`/`unlock` is being prioritized over `checkpoint`/`restore` and lockdown on usage.

- unlock -> checkpoint/modify/restore -> lock: correct, this is standard pattern
- lock -> checkpoint/modify/restore: will throw, must be unlocked
- modify -> lock: will throw, must check-in before locking

### Unlocked by default

To lower learning curve, all objects are unlocked initially and locked explicitly.

### Repeated `lock()` and `unlock()` is no-op

```ts
set = new Set();

lock(set);
lock(set); // No-op.

unlock(set);
unlock(set); // No-op.
```
