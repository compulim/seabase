function assertIterable(value: unknown, name: string): asserts value is Iterable<unknown> {
  if (
    typeof value !== 'object' ||
    value === null ||
    typeof (value as Partial<Iterable<unknown>>)[Symbol.iterator] !== 'function'
  ) {
    throw new TypeError(`"${name}" must be iterable`);
  }
}

/**
 * Bulk replaces elements of the array in-place, elements are validated before they are written.
 *
 * - Only changed elements are written, so unchanged elements are not saved by undoable containers
 * - `value` is read once and not copied, it must not be the array itself or a view of it
 * - Not atomic, if validation failed, elements before the invalid one are already written
 */
function replaceArrayValues<T>(array: T[], value: readonly unknown[], validate: (value: unknown) => T): void {
  if (value === array) {
    return;
  }

  const { length } = value;

  for (let index = 0; index < length; index++) {
    const next = validate(value[index]);

    (index < array.length && Object.is(array[index], next)) || (array[index] = next);
  }

  array.length === length || (array.length = length);
}

/**
 * Bulk replaces values of the set by diffing in-place, values are validated by `set.add()`.
 *
 * - Only changed values are modified, so unchanged values are not re-added, e.g. userland returning a spread
 * - If `value` is a `Set` (most common, e.g. parsed by valibot), it is used as-is without copying
 * - Otherwise, `value` is copied into a `Set` for lookup, it could be a lazy iterator over the set itself
 * - Order of existing values are kept, new values are appended
 * - Not atomic, if validation failed, stale values are already deleted and some new values could be added
 */
function replaceSetValues<T>(set: Set<T>, value: unknown, name: string): void {
  if (value === set) {
    return;
  } else if (typeof value === 'undefined') {
    set.clear();

    return;
  }

  let nextValues: ReadonlySet<unknown>;

  if (value instanceof Set) {
    nextValues = value;
  } else {
    assertIterable(value, name);
    nextValues = new Set(value);
  }

  // Deleting the current value while iterating a `Set` is safe.
  for (const current of set) {
    nextValues.has(current) || set.delete(current);
  }

  for (const next of nextValues) {
    set.has(next as T) || set.add(next as T);
  }
}

export { replaceArrayValues, replaceSetValues };
