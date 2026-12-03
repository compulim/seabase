import { never, optional, strictObject, type InferOutput } from 'valibot';
import { nodeIdentifierSchema } from './NodeIdentifier.ts';

const blankNodeSchema = strictObject(
  {
    '@context': optional(never()),
    '@id': nodeIdentifierSchema
  },
  'Blank node must not contains any properties other than "@id"'
);

type BlankNode = InferOutput<typeof blankNodeSchema>;

export { blankNodeSchema, type BlankNode };
