import type { NodeIdentifier } from '../NodeIdentifier.ts';

type NodeLike = {
  readonly '@id': NodeIdentifier;
  readonly identifier?: ReadonlySet<NodeIdentifier> | undefined;
};

export default function* allIdenitifers(node: NodeLike): Generator<NodeIdentifier> {
  yield node['@id'];

  if (node.identifier) {
    for (const identifier of node.identifier) {
      yield identifier;
    }
  }
}
