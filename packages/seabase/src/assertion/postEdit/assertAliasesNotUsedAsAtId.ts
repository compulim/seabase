import { type NodeIdentifier } from '../../schema/NodeIdentifier.ts';

/**
 * "identifier" (aliases) of the node must not be used as "@id" by another node.
 *
 * Aliases used by multiple nodes are thrown when dirty aliases are resolved.
 */
export default function assertAliasesNotUsedAsAtId(
  aliases: Iterable<NodeIdentifier>,
  nodes: ReadonlyMap<NodeIdentifier, unknown>
): void {
  for (const alias of aliases) {
    if (nodes.has(alias)) {
      throw new Error(`"identifier" of "${alias}" is already used as "@id" by another node`);
    }
  }
}
