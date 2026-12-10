import { type NodeIdentifier } from '../../schema/NodeIdentifier.ts';

/** Update: "@id" is permanent, the updater must not change it. */
export default function assertAtIdUnchanged(atId: NodeIdentifier, nextAtId: unknown): void {
  if (nextAtId !== atId) {
    throw new Error(`Updater must not change "@id" from "${atId}" to "${nextAtId}"`);
  }
}
