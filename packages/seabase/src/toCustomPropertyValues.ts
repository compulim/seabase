import { type CustomPropertyValue } from './createCustomPropertyArray.ts';
import { forEachArrayElement } from './forEachArrayElement.ts';

function isCustomPropertyElement(value: unknown): value is CustomPropertyValue {
  return typeof value === 'number' ? !Number.isNaN(value) : typeof value === 'boolean' || typeof value === 'string';
}

/**
 * Validates the value of a custom property and returns a copy of its elements, holes and `undefined` are skipped.
 *
 * Value of a custom property must be an array of `boolean`, `number` (except `NaN`), or `string`.
 *
 * Every element is read once, getters could return a different value on next read, the copy should be used instead.
 */
function toCustomPropertyValues(key: string, value: unknown): CustomPropertyValue[] {
  const createError = () => new TypeError(`Value of "${key}" must be an array of boolean, number, or string`);

  if (!Array.isArray(value)) {
    throw createError();
  }

  const values: CustomPropertyValue[] = [];

  forEachArrayElement(value as readonly unknown[], element => {
    if (typeof element !== 'undefined') {
      if (!isCustomPropertyElement(element)) {
        throw createError();
      }

      values.push(element);
    }
  });

  return values;
}

export { toCustomPropertyValues };
