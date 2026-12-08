import { type NodeIdentifier } from './schema/NodeIdentifier.ts';

/**
 * Node of the graph.
 *
 * Nodes returned by the graph are locked, they can only be modified inside the updater of `upsert()`.
 *
 * Standard properties:
 *
 * - `@id`, required, constant and not modifiable
 * - `@type`, required, must contain at least 1 value
 * - `hasPart`/`isPartOf`, optional, must not contain `@id` or `identifier` of this node
 * - `identifier`, optional, must not contain `@id`
 * - `temporal`, optional, ISO timestamp string, e.g. `"2000-01-02T03:04:05.678Z"`
 *
 * Other properties are custom properties, their values must be array of `boolean`, `number`, or `string`.
 *
 * Optional properties are absent (`undefined`) when they are empty, userland should create them lazily:
 *
 * ```ts
 * node.hasPart ??= new Set();
 * node.hasPart.add('_:child');
 * ```
 */
type Node = {
  /** Always `undefined`, assumed "https://schema.org". */
  readonly '@context'?: undefined;
  readonly '@id': NodeIdentifier;
  '@type': Set<string>;
  hasPart?: Set<NodeIdentifier> | undefined;
  identifier?: Set<NodeIdentifier> | undefined;
  isPartOf?: Set<NodeIdentifier> | undefined;
  temporal?: string | undefined;
  [key: string]: unknown;
};

export { type Node };
