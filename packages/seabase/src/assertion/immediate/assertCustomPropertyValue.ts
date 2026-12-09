import { array, boolean, is, number, string, union } from 'valibot';

type CustomPropertyValue = boolean | number | string;

// Values must be JSON-serializable, holes are rejected as they read as `undefined`.
const customPropertyValueSchema = array(union([boolean(), number(), string()]));

/** Value of a custom property must be an array of `boolean`, `number`, or `string`, without holes. */
export default function assertCustomPropertyValue(
  key: string,
  value: unknown
): asserts value is readonly CustomPropertyValue[] {
  if (!is(customPropertyValueSchema, value)) {
    throw new TypeError(`Value of "${key}" must be an array of boolean, number, or string, without holes`);
  }
}
