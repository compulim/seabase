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
 * Bulk replaces elements of the array in-place, atomically.
 *
 * - All elements are validated before any element is written, if validation failed, the array is not modified
 * - Only changed elements are written, so unchanged elements are not saved by undoable containers
 * - `value` is read once, validated elements are copied before writing, so it could be a view of the array
 */
function replaceArrayValues<T>(array: T[], value: readonly unknown[], validate: (value: unknown) => T): void {
  if (value === array) {
    return;
  }

  const nextValues: T[] = [];

  for (let index = 0, { length } = value; index < length; index++) {
    nextValues.push(validate(value[index]));
  }

  const { length } = nextValues;

  for (let index = 0; index < length; index++) {
    const next = nextValues[index] as T;

    (index < array.length && Object.is(array[index], next)) || (array[index] = next);
  }

  array.length === length || (array.length = length);
}

/**
 * Bulk replaces values of the set by diffing in-place, atomically.
 *
 * - New values are validated by `validate` before the set is modified, if validation failed, the set is not modified
 * - `validate` must perform the same validation as `set.add()`, values already in the set are not validated
 * - Only changed values are modified, so unchanged values are not re-added, e.g. userland returning a spread
 * - If `value` is a `Set` (most common, e.g. parsed by valibot), it is used as-is without copying
 * - Otherwise, `value` is copied into a `Set` for lookup, it could be a lazy iterator over the set itself
 * - Order of existing values are kept, new values are appended
 */
function replaceSetValues<T>(set: Set<T>, value: unknown, name: string, validate: (value: unknown) => void): void {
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

  for (const next of nextValues) {
    set.has(next as T) || validate(next);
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
