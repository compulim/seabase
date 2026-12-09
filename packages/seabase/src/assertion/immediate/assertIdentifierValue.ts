import { is, set } from 'valibot';
import { nodeIdentifierSchema, type NodeIdentifier } from '../../schema/NodeIdentifier.ts';

const nodeIdentifierSetSchema = set(nodeIdentifierSchema);

/** "identifier" must be a `Set` of node identifier and must not contain "@id" of the node. */
export default function assertIdentifierValue(
  atId: NodeIdentifier,
  value: unknown
): asserts value is ReadonlySet<NodeIdentifier> {
  if (value instanceof Set && value.has(atId)) {
    throw new Error('Value of "@id" must not appear in the "identifier" property');
  } else if (!is(nodeIdentifierSetSchema, value)) {
    throw new TypeError('"identifier" must be a Set of node identifier');
  }
}
