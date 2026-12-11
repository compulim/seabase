import { type NodeIdentifier } from './schema/NodeIdentifier.ts';

/**
 * Node of the graph.
 *
 * Nodes are locked outside of `edit()`. Inside `edit()`, all nodes of the graph are writable, regardless where the node
 * instance is queried, node instances could be carried across `edit()`.
 *
 * Writes are validated immediately (fail-fast), invalid writes throw and leave the node unchanged. Rules which need
 * other nodes or could be temporal (e.g. empty `@type`, conflicting aliases, missing parts) are asserted when `edit()`
 * ends, if they fail, the whole graph is restored.
 *
 * Changes to `hasPart`/`isPartOf` are auto-inversed immediately, if the referenced node does not exist yet, it is
 * auto-inversed when the node is inserted in the same `edit()`.
 *
 * Deleted nodes throw on any property access, unless the `edit()` failed.
 *
 * Standard properties:
 *
 * - `@id`, required, constant and not modifiable
 * - `@type`, required, must contain at least 1 value
 * - `hasPart`/`isPartOf`, optional, must not contain `@id` or `identifier` of this node
 * - `identifier`, optional, must not contain `@id`
 * - `temporal`, optional, ISO timestamp string, e.g. `"2000-01-02T03:04:05.678Z"`
 *
 * Other properties are custom properties, their values must be array of `boolean`, `number`, `string`, or node reference.
 *
 * Elements of custom property arrays are validated on every write, invalid writes throw immediately and leave the array
 * unchanged, elements must be `boolean`, `number` (except `NaN`), `string`, or node reference.
 *
 * Node reference is a blank node, a strict object with "@id" only, e.g. `{ "@id": "_:person-1" }`:
 *
 * - other properties (including `@type`) are not allowed, referencing by `identifier` (alias) is not allowed
 * - must not reference the node itself, it throws immediately
 * - node references are copied into frozen objects when written
 * - referenced nodes must exist by their "@id" when `edit()` ends, they could be inserted later in the same `edit()`
 * - unlike `hasPart`/`isPartOf`, it is not auto-inversed, deleting a referenced node fails the `edit()`, unless all
 *   references to it are removed in the same `edit()`
 *
 * Holes and `undefined` are allowed inside `edit()`, they are removed when `edit()` finishes:
 *
 * - e.g. `delete array[1]`, `array[10] = 'x'`, `array.length = 10`, or `array.push(undefined)`
 * - inside `edit()`, holes read as `undefined`, e.g. via `array[1]`, `[...array]`, or `for...of`
 * - after `edit()`, remaining elements are moved forward, indices may shift, e.g. `['a', , 'c']` becomes `['a', 'c']`
 * - arrays which become empty are removed, the property becomes absent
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
