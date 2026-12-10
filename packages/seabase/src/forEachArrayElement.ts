const MAX_ARRAY_LENGTH = 4294967295;

/** Number of holes visited by the `for` loop before switching to `Object.getOwnPropertyNames()`, the array is likely sparse. */
const SPARSE_HOLE_THRESHOLD = 1024;

/** Returns the array index of the key, or `-1` if the key is not an array index. */
function toIndex(key: string | symbol): number {
  if (typeof key !== 'string') {
    return -1;
  }

  const index = +key;

  // Canonical array index only, e.g. "01", "1e3", or "-0" are not array indices.
  return index < MAX_ARRAY_LENGTH && String(index >>> 0) === key ? index : -1;
}

/**
 * Calls `fn` for every element of the array in ascending order of index, holes are skipped.
 *
 * Dense arrays are iterated by a `for` loop. After visiting many holes, the array is likely sparse (e.g. `length` set to
 * a huge number), remaining elements are iterated by `Object.getOwnPropertyNames()`, which costs the number of elements, not `length`.
 * Non-enumerable elements are also iterated, same as the `for` loop.
 *
 * `fn` may write to indices up to the current index, but must not write beyond it.
 */
function forEachArrayElement<T>(array: ArrayLike<T>, fn: (value: T, index: number) => void): void {
  const { length } = array;
  let holes = 0;

  for (let index = 0; index < length; index++) {
    if (index in array) {
      fn(array[index] as T, index);
    } else if (++holes > SPARSE_HOLE_THRESHOLD) {
      // Integer keys are listed in ascending order, non-enumerable elements are included.
      for (const key of Object.getOwnPropertyNames(array)) {
        const nextIndex = toIndex(key);

        nextIndex > index && nextIndex < length && fn(array[nextIndex] as T, nextIndex);
      }

      return;
    }
  }
}

export { forEachArrayElement, toIndex };
