import { type NodeIdentifier } from '../../schema/NodeIdentifier.ts';

type NodeLike = {
  readonly '@id': NodeIdentifier;
  readonly identifier?: ReadonlySet<NodeIdentifier> | undefined;
};

/** Insert: the queried identifier must be either "@id" or one of the "identifier" of the new node, otherwise, the new node is discarded. */
export default function assertInsertedIdentifier(node: NodeLike, identifier: NodeIdentifier): void {
  if (node['@id'] !== identifier && !node.identifier?.has(identifier)) {
    throw new Error(`Inserted node must have "${identifier}" in either "@id" or "identifier"`);
  }
}
