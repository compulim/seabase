import assertCustomPropertyValue from '../immediate/assertCustomPropertyValue.ts';

/**
 * Custom properties could be modified in-place by userland, values of modified custom properties must still be valid.
 *
 * Only modified custom properties are checked, removed custom properties are skipped.
 */
export default function assertCustomPropertiesValid(node: object, keys: Iterable<string>): void {
  for (const key of keys) {
    // Removed properties could fall back to inherited members, e.g. "toString", check own property only.
    const descriptor = Object.getOwnPropertyDescriptor(node, key);

    descriptor && assertCustomPropertyValue(key, descriptor.value);
  }
}
