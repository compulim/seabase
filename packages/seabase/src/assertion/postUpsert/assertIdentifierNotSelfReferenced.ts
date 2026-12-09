import { type NodeIdentifier } from '../../schema/NodeIdentifier.ts';

type NodeLike = {
  readonly '@id': NodeIdentifier;
  readonly hasPart?: ReadonlySet<NodeIdentifier> | undefined;
  readonly isPartOf?: ReadonlySet<NodeIdentifier> | undefined;
};

/**
 * "identifier" (aliases) could be modified in-place by userland, added aliases must not be "@id" of the node, and must
 * not appear in "hasPart" or "isPartOf" of the node.
 */
export default function assertIdentifierNotSelfReferenced(node: NodeLike, aliases: Iterable<NodeIdentifier>): void {
  const atId = node['@id'];

  for (const alias of aliases) {
    if (alias === atId) {
      throw new Error('Value of "@id" must not appear in the "identifier" property');
    } else if (node.hasPart?.has(alias)) {
      throw new Error('"hasPart" property must not contains "@id" or "identifier" of this node');
    } else if (node.isPartOf?.has(alias)) {
      throw new Error('"isPartOf" property must not contains "@id" or "identifier" of this node');
    }
  }
}
