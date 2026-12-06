import { EMPTY_ITERATOR } from '../../noOp.ts';
import { type Node } from '../Node.ts';
import type { NodeIdentifier } from '../NodeIdentifier.ts';

export default function* allIdenitifers(node: Node): Generator<NodeIdentifier> {
  yield node['@id'];

  for (const identifier of node.identifier ?? EMPTY_ITERATOR) {
    yield identifier;
  }
}
