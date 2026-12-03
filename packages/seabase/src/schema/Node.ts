import {
  array,
  boolean,
  date,
  minLength,
  minSize,
  never,
  number,
  objectWithRest,
  optional,
  pipe,
  set,
  strictObject,
  string,
  union,
  type InferOutput
} from 'valibot';
import { nodeIdentifierSchema } from './NodeIdentifier.ts';

const nodeBasicSchema = strictObject({
  '@context': optional(never('"@context" must not be set')),
  '@id': nodeIdentifierSchema,
  '@type': set(string(), '"@type" must be a Set'),
  hasPart: optional(pipe(set(nodeIdentifierSchema), minSize(1, '"hasPart" must be a Set with at least one element'))),
  identifier: optional(pipe(set(nodeIdentifierSchema), minSize(1, '"identifier" must be a Set with at least one element'))),
  isPartOf: optional(pipe(set(nodeIdentifierSchema), minSize(1, '"isPartOf" must be a Set with at least one element'))),
  temporal: optional(date('"temporal" must be a singular Date object'))
});

const nodeRestEntrySchema = pipe(
  array(union([boolean(), number(), string()], 'Must be primities or JSON literals in array')),
  minLength(1, 'Must have at least one element')
);

const nodeSchema = objectWithRest(nodeBasicSchema.entries, nodeRestEntrySchema);

type NodeBasic = InferOutput<typeof nodeBasicSchema>;
type NodeRest = { [key: string]: InferOutput<typeof nodeRestEntrySchema> };

type Node = NodeBasic & { [key: string]: unknown };

export { nodeBasicSchema, nodeRestEntrySchema, nodeSchema, type Node, type NodeBasic, type NodeRest };
