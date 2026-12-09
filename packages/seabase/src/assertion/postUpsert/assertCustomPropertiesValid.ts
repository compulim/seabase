import assertCustomPropertyValue from '../immediate/assertCustomPropertyValue.ts';

/**
 * Custom properties could be modified in-place by userland, values of modified custom properties must still be valid.
 *
 * Only modified custom properties are checked, removed custom properties are skipped.
 */
export default function assertCustomPropertiesValid(node: object, keys: Iterable<string>): void {
  for (const key of keys) {
    const value = (node as Record<string, unknown>)[key];

    typeof value === 'undefined' || assertCustomPropertyValue(key, value);
  }
}
