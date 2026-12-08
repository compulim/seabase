import { type InferOutput, type LooseObjectSchema } from 'valibot';
declare const nodeCoreEntriesSchema: ObjectEntries;
declare const nodeSchema: any;
type NodeInit = InferOutput<LooseObjectSchema<typeof nodeCoreEntriesSchema, undefined>>;
export { nodeSchema, type NodeInit };
