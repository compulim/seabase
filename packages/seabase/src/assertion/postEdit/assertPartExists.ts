import { type NodeIdentifier } from '../../schema/NodeIdentifier.ts';

/**
 * Nodes referenced by "hasPart", "isPartOf", or node references (blank node) of custom properties must exist by their
 * "@id" when the transaction is committed.
 *
 * @param key Key of the property referencing the node, e.g. "hasPart", "isPartOf", or a custom property.

 * @param aliasMap Maps alias to "@id" of the node owning the alias.
 */
export default function assertPartExists(
  ownerAtId: NodeIdentifier,
  key: string,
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
