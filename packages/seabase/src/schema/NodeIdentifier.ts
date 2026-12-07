import { custom, union, type InferOutput } from 'valibot';

const nodeIdentifierSchema = union([
  custom<`${'https://' | 'urn:'}${string}`>(
    value =>
      typeof value === 'string' && URL.canParse(value) && (value.startsWith('https://') || value.startsWith('urn:')),
    'Must be an URL starts with https:// or urn:'
  ),
  custom<`_:${string}`>(
    value => typeof value === 'string' && value.startsWith('_:') && value.length > 2,
    'Must be a blank node identifiers'
  )
]);

type NodeIdentifier = InferOutput<typeof nodeIdentifierSchema>;

export { nodeIdentifierSchema, type NodeIdentifier };
