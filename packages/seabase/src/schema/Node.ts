import {
  array,
  boolean,
  check,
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
import { nodeIdentifierSchema } from './NodeIdentifier.ts';
import { nodeReferenceSchema } from './NodeReference.ts';

const nodeCoreEntriesSchema = {
  /** Do not set @context, assumed "https://schema.org" */
  '@context': optional(never()),
  /** True identifier, cannot be changed after construction. */
  '@id': nodeIdentifierSchema,
  '@type': pipe(set(string()), minSize(1)),

  /** Aliasing identifier, can be changed. */
  identifier: optional(pipe(set(nodeIdentifierSchema), minSize(1))),

  /** List of nodes owned by this node (list of children). */
  hasPart: optional(pipe(set(nodeReferenceSchema), minSize(1))),

  /** List of nodes owning this node (list of parent). */
  isPartOf: optional(pipe(set(nodeReferenceSchema), minSize(1))),

  /**
   * Date-like object for sorting purpose.
   *
   * @see Graph.getSortedPartIdentifiers
   */
  temporal: optional(date())
} satisfies ObjectEntries;

// NOT-A-TODO: Add JSON literals.
const nodePrimitiveValueSchema = union([boolean(), number(), string()]);
const nodeRestValueSchema = union([nodePrimitiveValueSchema, array(nodePrimitiveValueSchema)]);

const nodeSchema = pipe(
  objectWithRest(nodeCoreEntriesSchema, nodeRestValueSchema),
  // Value of "@id" must not appear in the "identifier" property.
  // TODO: Add tests.
  check(value => !value.identifier?.has(value['@id']), 'Value of "@id" must not appear in the "identifier" property'),
  // "hasPart" property must not contains "@id" or "identifier" of itself.
  // TODO: Add tests.
  check(value => {
    if (!value.hasPart) {
      return true;
    }

    const selfIdentifiers = new Set([value['@id'], ...(value.identifier ?? [])]);

    for (const hasPartId of value.hasPart) {
      if (selfIdentifiers.has(hasPartId['@id'])) {
        return false;
      }
    }

    return true;
  }, '"hasPart" property must not contains "@id" or "identifier" of this node'),
  // "isPartOf" property must not contains "@id" or "identifier" of itself.
  // TODO: Add tests.
  check(value => {
    if (!value.isPartOf) {
      return true;
    }

    const selfIdentifiers = new Set([value['@id'], ...(value.identifier ?? [])]);

    for (const isPartOfId of value.isPartOf) {
      if (selfIdentifiers.has(isPartOfId['@id'])) {
        return false;
      }
    }

    return true;
  }, '"isPartOf" property must not contains "@id" or "identifier" of this node')
);

// "objectWithRest" cannot be completely represented in TypeScript, the closest is "looseObject".
type Node = InferOutput<LooseObjectSchema<typeof nodeCoreEntriesSchema, undefined>>;

export { nodeSchema, type Node };
