/**
 * Element of a custom property must be `boolean`, `number`, or `string`.
 *
 * Same as elements accepted by `assertCustomPropertyValue()`, `NaN` is rejected.
 */
export default function assertCustomPropertyElement(key: string, value: unknown): void {
  if (typeof value === 'number' ? Number.isNaN(value) : typeof value !== 'boolean' && typeof value !== 'string') {
    throw new TypeError(`Element of "${key}" must be a boolean, number, or string`);
  }
}
