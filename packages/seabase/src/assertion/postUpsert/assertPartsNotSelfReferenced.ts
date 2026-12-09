import { type NodeIdentifier } from '../../schema/NodeIdentifier.ts';

type NodeLike = {
  readonly '@id': NodeIdentifier;
  readonly identifier?: ReadonlySet<NodeIdentifier> | undefined;
};

type PartKey = 'hasPart' | 'isPartOf';

/** "hasPart" and "isPartOf" could be modified in-place by userland, added parts must not be "@id" or "identifier" of the node. */
export default function assertPartsNotSelfReferenced(
  node: NodeLike,
  key: PartKey,
  partIds: Iterable<NodeIdentifier>
): void {
  const atId = node['@id'];

  for (const partId of partIds) {
    if (partId === atId || node.identifier?.has(partId)) {
      throw new Error(`"${key}" property must not contains "@id" or "identifier" of this node`);
    }
  }
}
