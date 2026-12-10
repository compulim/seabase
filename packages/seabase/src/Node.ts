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
 * Elements of custom property arrays are validated on every write, invalid writes throw immediately and leave the array
 * unchanged, elements must be `boolean`, `number` (except `NaN`), or `string`.
 *
 * Holes and `undefined` are allowed inside the updater, they are removed when the update finishes:
 *
 * - e.g. `delete array[1]`, `array[10] = 'x'`, `array.length = 10`, or `array.push(undefined)`
 * - inside the updater, holes read as `undefined`, e.g. via `array[1]`, `[...array]`, or `for...of`
 * - after the update, remaining elements are moved forward, indices may shift, e.g. `['a', , 'c']` becomes `['a', 'c']`
 * - arrays which become empty are removed, the property becomes absent
 * - same applies to arrays assigned to the node or returned by the updater, e.g. `node.name = ['a', undefined]`
 * - arrays detached from the node (e.g. replaced by another array) are not modified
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
