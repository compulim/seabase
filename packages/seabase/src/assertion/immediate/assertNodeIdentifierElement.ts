import { is } from 'valibot';
import { nodeIdentifierSchema } from '../../schema/NodeIdentifier.ts';

/** Values added to "hasPart", "identifier", and "isPartOf" must be node identifiers. */
export default function assertNodeIdentifierElement(value: unknown): void {
  if (!is(nodeIdentifierSchema, value)) {
    throw new TypeError('Value must be a node identifier');
  }
}
