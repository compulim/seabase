import { type NodeIdentifier } from '../../schema/NodeIdentifier.ts';

/**
 * "@id" of the node must not be used as "identifier" (alias) by another node.
 *
 * @param aliasMap Maps alias to "@id" of the node owning the alias.
 */
export default function assertAtIdNotAliased(
  atId: NodeIdentifier,
  aliasMap: ReadonlyMap<NodeIdentifier, NodeIdentifier>
): void {
  const aliasOf = aliasMap.get(atId);

  if (aliasOf && aliasOf !== atId) {
    throw new Error(`"@id" of "${atId}" is already used as "identifier" by node "${aliasOf}"`);
  }
}
