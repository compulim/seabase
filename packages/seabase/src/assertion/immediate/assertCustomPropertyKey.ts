/** Keys starting with "@" are reserved and not supported as custom properties. */
export default function assertCustomPropertyKey(key: string): void {
  if (key.startsWith('@')) {
    throw new TypeError(`Property "${key}" is not supported`);
  }
}
