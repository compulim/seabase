import { custom, type InferOutput } from 'valibot';

const nodeIdentifierSchema = custom<`${'_:' | 'https://' | 'urn:'}${string}`>(
  value =>
    typeof value === 'string' &&
    (value.startsWith('_:') || (URL.canParse(value) && (value.startsWith('https://') || value.startsWith('urn:')))),
  'Node identifier must starts with https://, urn:, or _:'
);

type NodeIdentifier = InferOutput<typeof nodeIdentifierSchema>;

export { nodeIdentifierSchema, type NodeIdentifier };
