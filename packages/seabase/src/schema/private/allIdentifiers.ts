import { type Node } from '../Node.ts';
import type { NodeIdentifier } from '../NodeIdentifier.ts';

export default function* allIdenitifers(node: Node): Generator<NodeIdentifier> {
  yield node['@id'];

  if (node.identifier) {
    for (const identifier of node.identifier) {
      yield identifier;
    }
  }
}
