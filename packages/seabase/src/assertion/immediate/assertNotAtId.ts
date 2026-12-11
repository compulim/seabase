import { type NodeIdentifier } from '../../schema/NodeIdentifier.ts';

type LinkKey = 'hasPart' | 'identifier' | 'isPartOf';

/**
 * "@id" is permanent, it must never appear in "hasPart", "identifier", or "isPartOf" of the same node.
 *
 * Unlike "identifier" (aliases) of the node, which could be removed later, this is never temporal and fails fast.
 */
export default function assertNotAtId(atId: NodeIdentifier, key: LinkKey, value: unknown): void {
  if (value === atId) {
    throw new Error(
      key === 'identifier'
        ? 'Value of "@id" must not appear in the "identifier" property'
        : `"${key}" property must not contains "@id" or "identifier" of this node`
    );
  }
}
