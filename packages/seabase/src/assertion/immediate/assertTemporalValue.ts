import { is, isoTimestamp, pipe, string } from 'valibot';

const temporalSchema = pipe(string(), isoTimestamp());

/** "temporal" is optional and must be an ISO timestamp, e.g. `"2000-01-02T03:04:05.678Z"`. */
export default function assertTemporalValue(value: unknown): asserts value is string | undefined {
  if (typeof value !== 'undefined' && !is(temporalSchema, value)) {
    throw new TypeError('"temporal" must be an ISO timestamp');
  }
}
