import { type NodeIdentifier } from '../../schema/NodeIdentifier.ts';

type NodeLike = {
  readonly '@id': NodeIdentifier;
  readonly hasPart?: ReadonlySet<NodeIdentifier> | undefined;
  readonly identifier?: ReadonlySet<NodeIdentifier> | undefined;
  readonly isPartOf?: ReadonlySet<NodeIdentifier> | undefined;
};

function assertPartsNotContain(
  hasPart: ReadonlySet<NodeIdentifier> | undefined,
  isPartOf: ReadonlySet<NodeIdentifier> | undefined,
  selfId: NodeIdentifier
): void {
  if (hasPart?.has(selfId)) {
    throw new Error('"hasPart" property must not contains "@id" or "identifier" of this node');
  } else if (isPartOf?.has(selfId)) {
    throw new Error('"isPartOf" property must not contains "@id" or "identifier" of this node');
  }
}

/**
 * "hasPart", "identifier" and "isPartOf" could be modified in-place by userland. "@id" must not appear in "identifier",
 * and "@id" or "identifier" of the node must not appear in "hasPart" or "isPartOf".
 */
export default function assertNotSelfReferenced(node: NodeLike): void {
  const { '@id': atId, hasPart, identifier, isPartOf } = node;

  if (identifier?.has(atId)) {
    throw new Error('Value of "@id" must not appear in the "identifier" property');
  }

  if (!hasPart && !isPartOf) {
    return;
  }

  assertPartsNotContain(hasPart, isPartOf, atId);

  if (identifier) {
    for (const alias of identifier) {
      assertPartsNotContain(hasPart, isPartOf, alias);
    }
  }
}
