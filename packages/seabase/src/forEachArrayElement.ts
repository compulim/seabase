const MAX_ARRAY_LENGTH = 4294967295;

/** Number of holes visited by the `for` loop before switching to property names, the array is likely sparse. */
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
 * Returns indices of elements after `start` and before `length`, including non-enumerable and inherited elements.
 *
 * Costs the number of own and inherited properties, not `length`. Indices are in ascending order without duplicates.
 */
function getElementIndices(array: ArrayLike<unknown>, start: number, length: number): number[] {
  let indices: number[] = [];
  let isSorted = true;

  for (let target: object | null = array; target; target = Object.getPrototypeOf(target)) {
    const lastLength = indices.length;

    // Integer keys of the same object are listed in ascending order.
    for (const key of Object.getOwnPropertyNames(target)) {
      const index = toIndex(key);

      index > start && index < length && indices.push(index);
    }

    // Indices from prototypes are interleaved with and could be shadowed by the ones before.
    lastLength && indices.length > lastLength && (isSorted = false);
  }

  if (!isSorted) {
    indices = Array.from(new Set(indices)).sort((x, y) => x - y);
  }

  return indices;
}

/**
 * Calls `fn` for every element of the array in ascending order of index, holes are skipped.
 *
 * Same as the `in` operator, non-enumerable and inherited elements are iterated.
 *
 * Dense arrays are iterated by a `for` loop. After visiting many holes, the array is likely sparse (e.g. `length` set to
 * a huge number), remaining elements are iterated by their property names, which costs the number of elements, not
 * `length`.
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
      for (const nextIndex of getElementIndices(array, index, length)) {
        fn(array[nextIndex] as T, nextIndex);
      }

      return;
    }
  }
}

export { forEachArrayElement, toIndex };
