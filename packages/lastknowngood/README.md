# lastknowngood

`Map`, `Set`, and arrays that can be checkpointed and restored to the last known good state.

```ts
import { Array, checkpoint, OrderedMap, OrderedSet, restore } from '@compulim/lastknowngood';

const map = new OrderedMap([
  [1, 'one'],
  [2, 'two']
]); // Initial content is the checkpoint.

map.set(3, 'three');
checkpoint(map); // Last known good is now 1, 2, 3.

map.delete(2);
map.set(4, 'four');
restore(map); // Back to 1, 2, 3, in the same order.

const array = new Array(1, 2, 3);

array.push(4);
array.sort((x, y) => y - x);
restore(array); // [1, 2, 3]
```

## API

| Export                                           | Description                                                                                   |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `checkpoint(target)`                             | Saves the current content as the last known good. Throws `TypeError` for other objects.       |
| `restore(target)`                                | Restores the content to the last known good. Throws `TypeError` for other objects.            |
| `lock(target)`                                   | Locks the object, see [Lock and unlock](#lock-and-unlock).                                    |
| `unlock(target)`                                 | Unlocks the object, see [Lock and unlock](#lock-and-unlock).                                  |
| `isLocked(target)`                               | Returns `true` if the object is locked.                                                       |
| `hasChanges(target)`                             | Returns `true` if changed since the last checkpoint or restore, i.e. `lock()` will throw.     |
| `StrictOrderedSet`, `OrderedSet`, `UnorderedSet` | Subclasses of `Set`.                                                                          |
| `StrictOrderedMap`, `OrderedMap`, `UnorderedMap` | Subclasses of `Map`.                                                                          |
| `Array`                                          | Subclass of `Array`, `Array.isArray()` returns `true`. Same constructor signature as `Array`. |

- Content passed to the constructor (or `Array.from()`/`Array.of()`) is the initial checkpoint.
- `Array`, `Set` and `Map` classes cannot be subclassed (except the built-in `StrictOrdered*` → `Ordered*` → `Unordered*` chain), constructing a subclass throws `TypeError`. Use composition instead.
- Only 1 checkpoint is kept, `checkpoint()` replaces the previous one.
- Only 1 level deep, nested objects are not checkpointed.
- Changes reverted manually (e.g. adding then deleting a value) are still changes for `hasChanges()` and `lock()`, call `checkpoint()` or `restore()` to clear them.
- The `checkpoint`, `restore`, `lock`, `unlock`, `isLocked` and `hasChanges` symbols are registered via `Symbol.for('@compulim/lastknowngood/<name>')`, e.g. `Symbol.for('@compulim/lastknowngood/checkpoint')`, so multiple copies of this package work together.
- `LastKnownGoodArray.from()` and `LastKnownGoodArray.of()` called on `LastKnownGoodArray` of another copy of this package (branded via `Symbol.for('@compulim/lastknowngood/Array')`) delegate to that copy, so the elements are checkpointed.

### Lock and unlock

```ts
const set = new OrderedSet([1, 2]);

lock(set);
set.add(3); // Throws TypeError.
set.has(1); // Reads are allowed, returns true.

unlock(set);
set.add(3);
lock(set); // Throws TypeError, unchecked changes must be checkpointed or restored first.
checkpoint(set);
lock(set);
```

- Objects are unlocked by default.
- When locked, any member which could make a change throws `TypeError`, even if the call would not change anything, e.g. `map.set()` of the same value, `set.add()` of an existing value, `map.getOrInsert()` of an existing key, `array.sort()` of 1 element, or `array.push()` of nothing. This includes `checkpoint()`, `restore()`, `add()`, `set()`, `delete()`, `clear()`, `getOrInsert()`, `getOrInsertComputed()`, mutating array methods (`copyWithin()`, `fill()`, `pop()`, `push()`, `reverse()`, `shift()`, `sort()`, `splice()`, `unshift()`), and assigning or deleting array elements or `length`. Reads are allowed. See [`lock.golden.ts`](./src/lock.golden.ts).
- `lock()` throws `TypeError` if there are unchecked changes, call `checkpoint()` or `restore()` first. Writing the same value, e.g. `map.set(1, map.get(1))`, is not a change for `Map`/`Set`, but `array[0] = array[0]` is a change for `Array`.
- Calling `lock()` on a locked object, or `unlock()` on an unlocked object, does nothing.

See [`lock.golden.ts`](./src/lock.golden.ts) for more examples.

### Ordered vs. unordered

|                                         | `StrictOrdered*`                                   | `Ordered*`                                         | `Unordered*`                              |
| --------------------------------------- | -------------------------------------------------- | -------------------------------------------------- | ----------------------------------------- |
| Iteration order on restore              | Same as checkpoint                                 | Same as checkpoint                                 | Restored keys/values are moved to the end |
| Order seen by `structuredClone()`, etc. | Same as checkpoint                                 | Stale until the next iteration via the object      | Restored keys/values are moved to the end |
| Memory                                  | Native + a copy of keys + changes since checkpoint | Native + a copy of keys + changes since checkpoint | Native + changes since checkpoint         |
| When the order is fixed                 | Eagerly on `restore()`, O(n) if order changed      | Lazily on the next iteration, O(n) if changed      | Never                                     |

Use `Unordered*` when the iteration order does not matter. Use `StrictOrdered*` only when the object is read by native readers, such as `structuredClone()`. See [`ordering.golden.ts`](./src/ordering.golden.ts) for their differences.

`StrictOrdered*` is a subclass of `Ordered*`, which is a subclass of `Unordered*`.

Benchmark of `npm run benchmark` (Node.js 22), N = 10,000, after deleting the first key and calling `restore()`:

| Scenario                     | `StrictOrdered*` | `Ordered*`   | `Unordered*` | Note                                                      |
| ---------------------------- | ---------------- | ------------ | ------------ | --------------------------------------------------------- |
| `Map`: restore               | 763 µs/op        | **18 µs/op** | **15 µs/op** | Strict ordered is ~42x slower, it reorders eagerly (O(n)) |
| `Map`: restore, then iterate | 845 µs/op        | 851 µs/op    | **51 µs/op** | Same cost for both ordered variants, reorder is paid once |
| `Set`: restore               | 757 µs/op        | **17 µs/op** | **16 µs/op** | Strict ordered is ~44x slower, it reorders eagerly (O(n)) |
| `Set`: restore, then iterate | 760 µs/op        | 763 µs/op    | **25 µs/op** | Same cost for both ordered variants, reorder is paid once |

At N = 10, strict ordered is ~3x slower than ordered on restore. Other operations (read, write, `checkpoint()`) are the same as `Ordered*`.

## Performance

Content is never cloned. Only the original values of changed items are saved.

| Operation                          | Cost                                                                          |
| ---------------------------------- | ----------------------------------------------------------------------------- |
| Read (`get()`, `has()`, `[index]`) | Same as native (array is a `Proxy`)                                           |
| Write                              | O(1), saves the original value on first change                                |
| `checkpoint()`                     | O(changes since last checkpoint)                                              |
| `restore()`                        | O(changes since last checkpoint), `StrictOrdered*` adds O(n) if order changed |
| `clear()`                          | O(n), every value is saved                                                    |
| `Array`: truncate (`length = n`)   | O(truncated), see [Limitations](#limitations) for sparse arrays               |

Run `npm run benchmark` to compare against an `Object.freeze()` baseline (checkpoint freezes the current object, the first write after checkpoint copies it, restore swaps back to the frozen object).

## Limitations

- Changes made via native prototype methods called on the object, e.g. `Set.prototype.add.call(set, 1)` or `Map.prototype.set.call(map, 1, 1)`, modify the content but are not tracked and will not be restored. Supporting them would require a `Proxy` around `Set`/`Map`, which is too expensive for every operation. Always call methods on the object itself.
- For `Ordered*`, the order is fixed lazily on the next iteration via the object (e.g. `for...of`, `forEach()`, `keys()`, `union()`). Native readers bypassing overridden methods (e.g. `Map.prototype.keys.call(map)`, `Set.prototype.values.call(set)`, `structuredClone()`) may see a stale order until then. Use `StrictOrdered*` if this matters. See [`Map.exception.test.ts`](./src/Map.exception.test.ts) and [`Set.exception.test.ts`](./src/Set.exception.test.ts).
- `restore()` could ruin live iterators: `Ordered*` and `StrictOrdered*` are restored by reinserting entries, so an iterator or `forEach()` running during `restore()` may revisit entries or never terminate. Avoid calling `restore()` while iterating the same object. See [`Set.exception.test.ts`](./src/Set.exception.test.ts).
- `Array`:
  - Only elements and `length` can be modified. Setting non-index properties (e.g. `array.value = 1`) throws `TypeError`.
  - Elements must be data properties (accessors and non-writable elements throw `TypeError`), `Object.freeze()`/`Object.preventExtensions()`/`Object.setPrototypeOf()` throw `TypeError`.
  - Methods which create new arrays (e.g. `map()`, `filter()`, `slice()`, `splice()`) return native arrays.
  - Every access goes through a `Proxy`, reads and iterations are slower than native arrays.
  - Truncating (e.g. `array.length = 0`) checks the truncated indices one by one. If more than 1,024 holes are found, all existing indices are enumerated instead, once per checkpoint. Thus, truncating a sparse array costs O(elements in the array), not O(elements truncated). For example, removing the last 10,000 indices of a 4,000,000-element array with every other index being a hole takes ~150 ms, while the same on a dense array takes ~1 ms.
