import { type InferOutput } from 'valibot';
declare const nodeIdentifierSchema: any;
type NodeIdentifier = InferOutput<typeof nodeIdentifierSchema>;
export { nodeIdentifierSchema, type NodeIdentifier };
