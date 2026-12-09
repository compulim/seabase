import { type NodeIdentifier } from '../../schema/NodeIdentifier.ts';

type PartKey = 'hasPart' | 'isPartOf';

/**
 * Nodes referenced by "hasPart" or "isPartOf" must exist by their "@id" when the transaction is committed.
 *
 * During the transaction, a node could reference a node which will be inserted later in the same transaction.
 *
 * @param aliasMap Maps alias to "@id" of the node owning the alias.
 */
export default function assertPartExists(
  ownerAtId: NodeIdentifier,
  key: PartKey,
  partId: NodeIdentifier,
  nodes: ReadonlyMap<NodeIdentifier, unknown>,
  aliasMap: ReadonlyMap<NodeIdentifier, NodeIdentifier>
): void {
  if (nodes.has(partId)) {
    return;
  } else if (aliasMap.has(partId)) {
    throw new Error(`"${key}" of node "${ownerAtId}" must reference "@id" instead of "identifier" of "${partId}"`);
  }

  throw new Error(`Node "${partId}" referenced by "${key}" of node "${ownerAtId}" does not exist`);
}
