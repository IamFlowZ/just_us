import { describe, expect, it } from 'vitest';
import { FORBIDDEN_CLAIM_RULES, findForbiddenClaims } from './forbidden-claims.js';
import { collapseWhiteSpace, readKitTemplates, readRepositoryFile } from './marketing-kit-files.js';

/** The numbered items of the fact base's §10, white space collapsed. */
function factBaseClaims(): readonly string[] {
  const factBase = readRepositoryFile('docs/research/M2-28-marketing-fact-base.md');
  const section = /^## 10\. .*\n([\s\S]*?)^## 11\. /m.exec(factBase)?.[1] ?? '';
  return section
    .split(/^\d+\. /m)
    .slice(1)
    .map(collapseWhiteSpace);
}

describe('FORBIDDEN_CLAIM_RULES', () => {
  it('has the 18 claims of the fact base, in its words and order, and replaces only rules 3 and 4', () => {
    expect(FORBIDDEN_CLAIM_RULES.map(({ id }) => id)).toEqual(
      Array.from({ length: 18 }, (_unused, index) => index + 1),
    );
    expect(
      FORBIDDEN_CLAIM_RULES.map(
        ({ claim, replacedFactBaseClaim }) => replacedFactBaseClaim ?? claim,
      ),
    ).toEqual(factBaseClaims());
    // Readers can ask for the digest since M4-01 (item 3), and the code is public since 2026-12-28 (item 4, M2-34).
    expect(
      FORBIDDEN_CLAIM_RULES.filter(
        ({ replacedFactBaseClaim }) => replacedFactBaseClaim !== undefined,
      ).map(({ id }) => id),
    ).toEqual([3, 4]);
  });

  it.each(FORBIDDEN_CLAIM_RULES)('rule $id catches each of its examples', (rule) => {
    expect(rule.examples.length).toBeGreaterThan(0);
    for (const example of rule.examples) {
      expect(
        findForbiddenClaims(example).map(({ ruleId }) => ruleId),
        example,
      ).toContain(rule.id);
    }
  });

  it('has no pattern that none of its rule’s examples reach', () => {
    for (const { id, patterns, examples } of FORBIDDEN_CLAIM_RULES) {
      for (const pattern of patterns) {
        expect(
          examples.some((example) => pattern.test(example)),
          `rule ${id}: ${pattern}`,
        ).toBe(true);
      }
    }
  });

  it('allows only sentences that are in the kit, with sign-up open or closed, and that its patterns match', () => {
    const kitSentences = [...readKitTemplates(false), ...readKitTemplates(true)].flatMap(
      ({ checkable }) => checkable.sentences.map(({ text }) => text),
    );
    for (const { id, allowedSentences, patterns } of FORBIDDEN_CLAIM_RULES) {
      for (const sentence of allowedSentences) {
        expect(kitSentences, `rule ${id}`).toContain(sentence);
        expect(
          patterns.some((pattern) => pattern.test(sentence)),
          sentence,
        ).toBe(true);
      }
    }
  });
});

describe('findForbiddenClaims', () => {
  it('allows a sentence for its own rule only, and only word for word', () => {
    expect(findForbiddenClaims('It is not a company or a nonprofit.')).toEqual([]);
    expect(findForbiddenClaims('It is a company.')).toEqual([
      { ruleId: 10, sentence: 'It is a company.' },
    ]);
  });

  it('allows saying where the code is', () => {
    expect(findForbiddenClaims('The code is at https://github.com/IamFlowZ/just_us.')).toEqual([]);
    expect(findForbiddenClaims('The code is public.')).toEqual([]);
  });

  it('checks each sentence of a line', () => {
    expect(
      findForbiddenClaims('This is not a government website. Sign up today.').map(
        ({ ruleId }) => ruleId,
      ),
    ).toEqual([3]);
  });
});
