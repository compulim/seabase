import { type NodeIdentifier } from '../../schema/NodeIdentifier.ts';

/**
 * "identifier" (aliases) of the node must not be used as "@id" or alias by another node.
 *
 * Unclaimed aliases are allowed, so the node could be checked before its aliases are claimed.
 *
 * @param aliasMap Maps alias to "@id" of the node owning the alias.
 */
export default function assertAliasesUnique(
  atId: NodeIdentifier,
  aliases: Iterable<NodeIdentifier>,
  nodes: ReadonlyMap<NodeIdentifier, unknown>,
  aliasMap: ReadonlyMap<NodeIdentifier, NodeIdentifier>
): void {
  for (const alias of aliases) {
    if (nodes.has(alias)) {
      throw new Error(`"identifier" of "${alias}" is already used as "@id" by another node`);
    }

    const aliasOf = aliasMap.get(alias);

    if (aliasOf && aliasOf !== atId) {
      throw new Error(`"identifier" of "${alias}" is already used by node "${aliasOf}"`);
    }
  }
}
