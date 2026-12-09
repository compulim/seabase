import { forEachArrayElement } from '../../forEachArrayElement.ts';

type CustomPropertyValue = boolean | number | string;

function isCustomPropertyElement(value: unknown): boolean {
  return typeof value === 'number' ? !Number.isNaN(value) : typeof value === 'boolean' || typeof value === 'string';
}

/**
 * Value of a custom property must be an array of `boolean`, `number` (except `NaN`), or `string`.
 *
 * Holes and `undefined` are allowed, they are removed when the value is written to the node.
 */
export default function assertCustomPropertyValue(
  key: string,
  value: unknown
): asserts value is readonly (CustomPropertyValue | undefined)[] {
  const createError = () => new TypeError(`Value of "${key}" must be an array of boolean, number, or string`);

  if (!Array.isArray(value)) {
    throw createError();
  }

  forEachArrayElement(value as readonly unknown[], element => {
    if (typeof element !== 'undefined' && !isCustomPropertyElement(element)) {
      throw createError();
    }
  });
}
