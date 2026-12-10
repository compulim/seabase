import { is, set, string } from 'valibot';

const typeSetSchema = set(string());

/** "@type" is required and must be a `Set` of string. */
export default function assertAtTypeValue(value: unknown): asserts value is Set<string> {
  if (typeof value === 'undefined') {
    throw new TypeError('"@type" of a node is required');
  } else if (!is(typeSetSchema, value)) {
    throw new TypeError('"@type" must be a Set of string');
  }
}
