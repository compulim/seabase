import {
  array,
  boolean,
  check,
  custom,
  date,
  minSize,
  never,
  number,
  objectWithRest,
  optional,
  pipe,
  set,
  string,
  union,
  type InferOutput,
  type LooseObjectSchema,
  type ObjectEntries
} from 'valibot';
import { isNodeIdentifierSet, type NodeIdentifierSet } from '../NodeIdentifierSet.ts';
import { nodeIdentifierSchema, type NodeIdentifier } from './NodeIdentifier.ts';
import allIdentifiers from './private/allIdentifiers.ts';

// Trusted sets are validated when they are modified, re-validating every identifier would be O(n) on every upsert.
const nodeIdentifierSetSchema = union([
  custom<NodeIdentifierSet>(value => isNodeIdentifierSet(value) && !!value.size, 'Must be a non-empty set'),
  pipe(set(nodeIdentifierSchema), minSize(1))
]);

/** Returns `true` if the set contains "@id" or any "identifier" of the node, without iterating the set. */
function hasIdentifier(partSet: ReadonlySet<NodeIdentifier>, identifiers: Iterable<NodeIdentifier>): boolean {
  for (const alias of identifiers) {
    if (partSet.has(alias)) {
      return true;
    }
  }

  return false;
}

const nodeCoreEntriesSchema = {
  /** Do not set @context, assumed "https://schema.org" */
  '@context': optional(never()),
  /** True identifier, cannot be changed after construction. */
  '@id': nodeIdentifierSchema,
  '@type': pipe(set(string()), minSize(1)),

  /** Aliasing identifier, can be changed. */
  identifier: optional(pipe(set(nodeIdentifierSchema), minSize(1))),

  /**
   * "@id" of nodes owned by this node (list of children), automatically inversed with "isPartOf".
   *
   * Note: use `toJSON()` to get a JSON-LD compatible value.
   */
  hasPart: optional(nodeIdentifierSetSchema),

  /**
   * "@id" of nodes owning this node (list of parent), automatically inversed with "hasPart".
   *
   * Note: use `toJSON()` to get a JSON-LD compatible value.
   */
  isPartOf: optional(nodeIdentifierSetSchema),

  /**
   * Date for sorting purpose.
   *
   * @see Graph.getSortedPartIdentifiers
   */
  dateCreated: optional(date())
} satisfies ObjectEntries;

// TODO: Add JSON literals.
const nodePrimitiveValueSchema = union([boolean(), number(), string()]);
// Custom property values must be an array to align with JSON-LD multi-valued properties.
const nodeRestValueSchema = array(nodePrimitiveValueSchema);

const nodeSchema = pipe(
  objectWithRest(nodeCoreEntriesSchema, nodeRestValueSchema),
  // Value of "@id" must not appear in the "identifier" property.
  check(value => !value.identifier?.has(value['@id']), 'Value of "@id" must not appear in the "identifier" property'),
  // "hasPart" property must not contains "@id" or "identifier" of itself.
  check(
    value => !value.hasPart || !hasIdentifier(value.hasPart, allIdentifiers(value)),
    '"hasPart" property must not contains "@id" or "identifier" of this node'
  ),
  // "isPartOf" property must not contains "@id" or "identifier" of itself.
  check(
    value => !value.isPartOf || !hasIdentifier(value.isPartOf, allIdentifiers(value)),
    '"isPartOf" property must not contains "@id" or "identifier" of this node'
  )
);

// "objectWithRest" cannot be completely represented in TypeScript, the closest is "looseObject".
/** Plain object which can be returned from the updater to replace the whole node. */
type NodeInit = InferOutput<LooseObjectSchema<typeof nodeCoreEntriesSchema, undefined>>;

export { nodeSchema, type NodeInit };
