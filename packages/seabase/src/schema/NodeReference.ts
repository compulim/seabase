import { strictObject, type InferOutput } from 'valibot';
import { nodeIdentifierSchema } from './NodeIdentifier.ts';

const nodeReferenceSchema = strictObject(
  {
    '@id': nodeIdentifierSchema
  },
  'Node reference must be a blank node'
);

type NodeReference = Readonly<InferOutput<typeof nodeReferenceSchema>>;

export { nodeReferenceSchema, type NodeReference };
