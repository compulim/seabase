import { is, set } from 'valibot';
import { nodeIdentifierSchema, type NodeIdentifier } from '../../schema/NodeIdentifier.ts';

type PartKey = 'hasPart' | 'isPartOf';

const nodeIdentifierSetSchema = set(nodeIdentifierSchema);

/** "hasPart" and "isPartOf" must be a `Set` of node identifier and must not contain "@id" of the node. */
export default function assertPartValue(
  atId: NodeIdentifier,
  key: PartKey,
  value: unknown
): asserts value is ReadonlySet<NodeIdentifier> {
  if (value instanceof Set && value.has(atId)) {
    throw new Error(`"${key}" property must not contains "@id" or "identifier" of this node`);
  } else if (!is(nodeIdentifierSetSchema, value)) {
    throw new TypeError(`"${key}" must be a Set of node identifier`);
  }
}
