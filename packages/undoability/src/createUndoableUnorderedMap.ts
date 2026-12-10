import { createUndoableMapWithOrder } from './createUndoableMap.ts';
// Namespace import so operations read as `undoableMap[Symbol.checkpoint]()`.
// eslint-disable-next-line import/no-namespace
import type * as Symbol from './symbol.ts';

/**
 * Undoable version of the `Map` which does not keep iteration order on restore, read-writeable, use
 * `[Symbol.checkpoint]()` or `[Symbol.restore]()` to save or discard changes.
 */
type UndoableUnorderedMap<K, V> = Map<K, V> & {
  readonly [Symbol.checkpoint]: () => boolean;
  readonly [Symbol.restore]: () => boolean;
};

/**
 * Creates an undoable `Map` which does not keep iteration order on restore, entries of `initial` will become the
 * checkpointed entries.
 *
 * Same as `createUndoableMap()`, except:
 *
 * - Restore is always O(changes), `createUndoableMap()` rebuilds the whole map (O(n)) to bring back the checkpointed
 *   order if any checkpointed keys were deleted
 * - After restore, iteration order is not kept, checkpointed keys which were deleted are restored to the end
 * - Use it if iteration order is not important, or the map is never iterated
 */
function createUndoableUnorderedMap<K, V>(
  initial?: Iterable<readonly [K, V]> | null | undefined
): UndoableUnorderedMap<K, V> {
  return createUndoableMapWithOrder(initial, false);
}

export { createUndoableUnorderedMap, type UndoableUnorderedMap };
