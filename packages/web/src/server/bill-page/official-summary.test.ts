import { SUMMARY_GENERATORS } from '@just-us/db';
import { hasErrorCode } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { loadBillPageFixture } from '../../testing/representative-bill-pages.js';
import { WEB_ERROR_CODES } from '../errors.js';
import type { OfficialSummaryCandidate } from '../read-models/bill-page-view.js';
import {
  OFFICIAL_SUMMARY_GENERATOR_BY_LEVEL,
  SUMMARY_GENERATOR_PROVENANCE,
  selectOfficialSummary,
} from './official-summary.js';
import { summaryDocumentText } from './summary-markdown.js';

const HR_1 = loadBillPageFixture('hr-1-119');
const HB_1001 = loadBillPageFixture('hb-1001-2026');
const CRS_CANDIDATES = HR_1.officialSummaryCandidates;
const LSA_CANDIDATE = HB_1001.officialSummaryCandidates[0];
const FIRST_CRS = CRS_CANDIDATES[0];
if (LSA_CANDIDATE === undefined || FIRST_CRS === undefined) {
  throw new Error('the H.R. 1 and HB 1001 fixtures must carry official summaries');
}
const PATH = '/bills/us/119/hr/1';

function expectCode(run: () => unknown, code: string): void {
  let thrown: unknown;
  try {
    run();
  } catch (error) {
    thrown = error;
  }
  expect(hasErrorCode(thrown, code), String(thrown)).toBe(true);
}

describe('selectOfficialSummary: the three states (S2)', () => {
  it('no candidates → none, for either level', () => {
    expect(selectOfficialSummary('federal', [], PATH)).toMatchObject({
      kind: 'none',
      level: 'federal',
    });
    expect(selectOfficialSummary('state', [], PATH)).toMatchObject({
      kind: 'none',
      level: 'state',
    });
  });

  it('one crs candidate → crs with no others', () => {
    const block = selectOfficialSummary('federal', [FIRST_CRS], PATH);
    expect(block).toMatchObject({ kind: 'crs', versionLabel: 'Public Law', otherSummaryCount: 0 });
  });

  it('four ordered crs candidates (H.R. 1) → the first, and a count of 3 others', () => {
    expect(CRS_CANDIDATES).toHaveLength(4);
    const block = selectOfficialSummary('federal', CRS_CANDIDATES, PATH);
    expect(block).toMatchObject({
      kind: 'crs',
      versionLabel: 'Public Law',
      actionDate: { iso: '2025-07-04', text: 'July 4, 2025' },
      otherSummaryCount: 3,
    });
  });

  it('never re-sorts: the order is M2-05’s, so a reversed input yields the reversed first', () => {
    const reversed = CRS_CANDIDATES.toReversed();
    const block = selectOfficialSummary('federal', reversed, PATH);
    expect(block).toMatchObject({ kind: 'crs', versionLabel: reversed[0]?.headline });
    expect(block).not.toMatchObject({ versionLabel: 'Public Law' });
  });

  it('one lsa candidate → lsa naming the version', () => {
    const block = selectOfficialSummary('state', [LSA_CANDIDATE], '/bills/in/2026/hb/1001');
    expect(block).toMatchObject({ kind: 'lsa', versionName: LSA_CANDIDATE.versionName });
    if (block.kind !== 'lsa') {
      throw new Error('expected lsa');
    }
    expect(summaryDocumentText(block.body).length).toBeGreaterThan(100);
  });

  it('two lsa candidates → WEB_SUMMARY_INVARIANT', () => {
    expectCode(
      () => selectOfficialSummary('state', [LSA_CANDIDATE, LSA_CANDIDATE], PATH),
      WEB_ERROR_CODES.WEB_SUMMARY_INVARIANT,
    );
  });

  it('checks every candidate: an llm row at index 2 still throws', () => {
    const candidates: OfficialSummaryCandidate[] = [...CRS_CANDIDATES];
    candidates[2] = { ...FIRST_CRS, generator: 'llm' };
    expectCode(
      () => selectOfficialSummary('federal', candidates, PATH),
      WEB_ERROR_CODES.WEB_UNOFFICIAL_SUMMARY,
    );
  });
});

describe('selectOfficialSummary never accepts generated text (S3)', () => {
  const generated = SUMMARY_GENERATORS.filter(
    (generator) => SUMMARY_GENERATOR_PROVENANCE[generator] === 'generated',
  );

  it('classifies exactly llm and human as generated today', () => {
    expect(generated.toSorted()).toEqual(['human', 'llm']);
  });

  describe.each(generated)('a %s candidate', (generator) => {
    it.each(['federal', 'state'] as const)(
      'throws WEB_UNOFFICIAL_SUMMARY on a %s bill',
      (level) => {
        const candidate = { ...FIRST_CRS, generator, model: null, promptVersion: null };
        expectCode(
          () => selectOfficialSummary(level, [candidate], PATH),
          WEB_ERROR_CODES.WEB_UNOFFICIAL_SUMMARY,
        );
      },
    );
  });

  it.each([
    ['crs with a model', 'federal', { ...FIRST_CRS, model: 'claude-x' }],
    ['crs with a prompt version', 'federal', { ...FIRST_CRS, promptVersion: 'v1' }],
    ['crs not current', 'federal', { ...FIRST_CRS, isCurrent: false }],
    ['crs on an Indiana bill', 'state', FIRST_CRS],
    ['lsa on a federal bill', 'federal', LSA_CANDIDATE],
    ['lsa with a model', 'state', { ...LSA_CANDIDATE, model: 'claude-x' }],
  ] as const)('%s throws WEB_UNOFFICIAL_SUMMARY', (_case, level, candidate) => {
    expectCode(
      () => selectOfficialSummary(level, [candidate], PATH),
      WEB_ERROR_CODES.WEB_UNOFFICIAL_SUMMARY,
    );
  });

  it('names the bill and the generator in the error, never the body', () => {
    const candidate = {
      ...FIRST_CRS,
      generator: 'llm' as const,
      bodyMarkdown: 'GENERATED-TEXT-SENTINEL',
    };
    try {
      selectOfficialSummary('federal', [candidate], PATH);
      expect.unreachable('the guard must throw');
    } catch (error) {
      expect(String(error)).toContain(PATH);
      expect(String(error)).toContain('llm');
      expect(String(error)).not.toContain('GENERATED-TEXT-SENTINEL');
    }
  });

  it('maps each level to its one official generator', () => {
    expect(OFFICIAL_SUMMARY_GENERATOR_BY_LEVEL).toEqual({ federal: 'crs', state: 'lsa' });
  });
});
