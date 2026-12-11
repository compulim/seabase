/** Values added to "@type" must be string. */
export default function assertTypeElement(value: unknown): void {
  if (typeof value !== 'string') {
    throw new TypeError('Value of "@type" must be a string');
  }
}
