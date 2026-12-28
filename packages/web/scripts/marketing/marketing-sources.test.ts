import { describe, expect, it } from 'vitest';
import { MARKETING_SOURCES, NO_CLAIM_MARK } from './marketing-sources.js';

describe('MARKETING_SOURCES', () => {
  it('uses ids a footnote mark can hold, and never the reserved no-claim id', () => {
    for (const id of Object.keys(MARKETING_SOURCES)) {
      expect(id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(id).not.toBe(NO_CLAIM_MARK);
    }
  });

  it('names a fact base section for every source and pins no empty quote', () => {
    for (const [id, { factBaseSection, evidence }] of Object.entries(MARKETING_SOURCES)) {
      expect(factBaseSection, id).toMatch(/^§\d+(?:\.\d+)?$/);
      if ('quote' in evidence) {
        expect(evidence.quote.trim(), id).not.toBe('');
      }
    }
  });
});
