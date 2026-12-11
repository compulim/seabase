import { type NodeIdentifier } from '../../schema/NodeIdentifier.ts';

/** Insert: "@id" of the new node must not be used as "@id" by another node, otherwise, the node is not inserted. */
export default function assertAtIdNotUsed(atId: NodeIdentifier, nodes: ReadonlyMap<NodeIdentifier, unknown>): void {
  if (nodes.has(atId)) {
    throw new Error(`"@id" of "${atId}" is already used by another node`);
  }
}
