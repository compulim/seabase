import { parse } from 'valibot';
import { nodeIdentifierSchema, type NodeIdentifier } from './NodeIdentifier.ts';

class NodeClass {
  constructor(atId: string) {
    this.#atId = parse(nodeIdentifierSchema, atId);
  }

  #atId: string;
  #atType: Set<string> = new Set();
  #hasPart: Set<NodeIdentifier> = new Set();
  #identifier: Set<NodeIdentifier> = new Set();
  #isPartOf: Set<NodeIdentifier> = new Set();

  get '@id'(): string {
    return this.#atId;
  }

  get '@type'(): Set<string> {
    return this.#atType;
  }

  get hasPart(): Set<NodeIdentifier> | undefined {
    return this.#hasPart.size ? this.#hasPart : undefined;
  }

  get identifier(): Set<NodeIdentifier> | undefined {
    return this.#identifier.size ? this.#identifier : undefined;
  }

  get isPartOf(): Set<NodeIdentifier> | undefined {
    return this.#isPartOf.size ? this.#isPartOf : undefined;
  }
}

export default NodeClass;
