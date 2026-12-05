import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { safeParse } from 'valibot';
import { nodeSchema } from './Node.ts';

const facility = { afterEach, beforeEach, describe, it };

function getIssueMessages(result: ReturnType<typeof safeParse<typeof nodeSchema>>): string[] {
  return result.issues?.map(({ message }) => message) ?? [];
}

scenario(
  'nodeSchema with "@id" in "identifier"',
  bdd => {
    bdd
      .given('a node with its "@id" in "identifier"', () => ({
        '@id': '_:person',
        '@type': new Set(['Person']),
        identifier: new Set(['urn:com-example:person', '_:person'])
      }))

      .when('parsed', node => safeParse(nodeSchema, node))

      .then('should fail', (_, result) => expect(result).toHaveProperty('success', false))
      .and('should have issue', (_, result) =>
        expect(getIssueMessages(result)).toEqual(['Value of "@id" must not appear in the "identifier" property'])
      );
  },
  facility
);

scenario(
  'nodeSchema with "@id" not in "identifier"',
  bdd => {
    bdd
      .given('a node with "identifier" different from "@id"', () => ({
        '@id': '_:person',
        '@type': new Set(['Person']),
        identifier: new Set(['urn:com-example:person'])
      }))

      .when('parsed', node => safeParse(nodeSchema, node))

      .then('should succeed', (_, result) => expect(result).toHaveProperty('success', true));
  },
  facility
);

scenario(
  'nodeSchema with "hasPart"',
  bdd => {
    bdd
      .given('a node with "identifier"', () => ({
        '@id': '_:person' as const,
        '@type': new Set(['Person']),
        identifier: new Set(['urn:com-example:person' as const])
      }))

      .when('parsed with "hasPart" containing its "@id"', node =>
        safeParse(nodeSchema, { ...node, hasPart: new Set([{ '@id': '_:other' }, { '@id': '_:person' }]) })
      )

      .then('should fail', (_, result) => expect(result).toHaveProperty('success', false))
      .and('should have issue', (_, result) =>
        expect(getIssueMessages(result)).toEqual([
          '"hasPart" property must not contains "@id" or "identifier" of this node'
        ])
      )

      .when('parsed with "hasPart" containing its "identifier"', node =>
        safeParse(nodeSchema, { ...node, hasPart: new Set([{ '@id': 'urn:com-example:person' }]) })
      )

      .then('should fail', (_, result) => expect(result).toHaveProperty('success', false))
      .and('should have issue', (_, result) =>
        expect(getIssueMessages(result)).toEqual([
          '"hasPart" property must not contains "@id" or "identifier" of this node'
        ])
      )

      .when('parsed with "hasPart" containing other nodes only', node =>
        safeParse(nodeSchema, {
          ...node,
          hasPart: new Set([{ '@id': '_:other' }, { '@id': 'urn:com-example:other' }])
        })
      )

      .then('should succeed', (_, result) => expect(result).toHaveProperty('success', true));
  },
  facility
);

scenario(
  'nodeSchema with "isPartOf"',
  bdd => {
    bdd
      .given('a node with "identifier"', () => ({
        '@id': '_:person' as const,
        '@type': new Set(['Person']),
        identifier: new Set(['urn:com-example:person' as const])
      }))

      .when('parsed with "isPartOf" containing its "@id"', node =>
        safeParse(nodeSchema, { ...node, isPartOf: new Set([{ '@id': '_:other' }, { '@id': '_:person' }]) })
      )

      .then('should fail', (_, result) => expect(result).toHaveProperty('success', false))
      .and('should have issue', (_, result) =>
        expect(getIssueMessages(result)).toEqual([
          '"isPartOf" property must not contains "@id" or "identifier" of this node'
        ])
      )

      .when('parsed with "isPartOf" containing its "identifier"', node =>
        safeParse(nodeSchema, { ...node, isPartOf: new Set([{ '@id': 'urn:com-example:person' }]) })
      )

      .then('should fail', (_, result) => expect(result).toHaveProperty('success', false))
      .and('should have issue', (_, result) =>
        expect(getIssueMessages(result)).toEqual([
          '"isPartOf" property must not contains "@id" or "identifier" of this node'
        ])
      )

      .when('parsed with "isPartOf" containing other nodes only', node =>
        safeParse(nodeSchema, {
          ...node,
          isPartOf: new Set([{ '@id': '_:other' }, { '@id': 'urn:com-example:other' }])
        })
      )

      .then('should succeed', (_, result) => expect(result).toHaveProperty('success', true));
  },
  facility
);
