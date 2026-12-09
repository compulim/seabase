import { type Node } from '../../Node.ts';

/** Updater must return a node. */
export default function assertNodeObject(value: unknown): asserts value is Node {
  if (typeof value !== 'object' || value === null) {
    throw new TypeError('Updater must return a node');
  }
}
