import { SUMMARY_GENERATORS } from '@just-us/db';
import { describe, expect, it } from 'vitest';
import { loadStoredJson } from '../../testing/read-model-fixtures.js';
import { WebStoredDataInvalidError } from '../errors.js';
import type { OfficialSummaryCandidate } from './bill-page-view.js';
import {
  compareOfficialSummaryCandidates,
  OFFICIAL_SUMMARY_GENERATORS,
  parseCrsActionDate,
} from './official-summary-candidates.js';

function candidate(overrides: Partial<OfficialSummaryCandidate>): OfficialSummaryCandidate {
  return {
    generator: 'crs',
    model: null,
    promptVersion: null,
    isCurrent: true,
    headline: 'Introduced in House',
    bodyMarkdown: 'Body.',
    versionSourceKey: 'ih',
    versionName: 'Introduced in House',
    versionSequence: 1,
    crsActionDate: '2025-01-01',
    generatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('OFFICIAL_SUMMARY_GENERATORS', () => {
  it('is crs and lsa, a subset of the stored vocabulary without llm or human', () => {
    expect(OFFICIAL_SUMMARY_GENERATORS).toEqual(['crs', 'lsa']);
    for (const generator of OFFICIAL_SUMMARY_GENERATORS) {
      expect(SUMMARY_GENERATORS).toContain(generator);
    }
    expect(OFFICIAL_SUMMARY_GENERATORS).not.toContain('llm');
    expect(OFFICIAL_SUMMARY_GENERATORS).not.toContain('human');
  });
});

describe('compareOfficialSummaryCandidates', () => {
  const latestAction = candidate({ crsActionDate: '2025-07-04', versionSourceKey: 'enr' });
  const earlierAction = candidate({ crsActionDate: '2025-05-22', versionSourceKey: 'eh' });
  const noAction = candidate({ generator: 'lsa', crsActionDate: null, versionSourceKey: 'lsa' });

  it('puts the latest CRS action date first and null dates last', () => {
    expect(
      [noAction, earlierAction, latestAction].toSorted(compareOfficialSummaryCandidates),
    ).toEqual([latestAction, earlierAction, noAction]);
  });

  it('breaks a date tie by generatedAt desc, then versionSequence desc, then versionSourceKey asc', () => {
    const newer = candidate({ generatedAt: '2026-02-01T00:00:00.000Z', versionSourceKey: 'b' });
    const older = candidate({ generatedAt: '2026-01-01T00:00:00.000Z', versionSourceKey: 'a' });
    expect(compareOfficialSummaryCandidates(newer, older)).toBeLessThan(0);
    const laterSequence = candidate({ versionSequence: 7, versionSourceKey: 'z' });
    const earlierSequence = candidate({ versionSequence: 2, versionSourceKey: 'a' });
    expect(compareOfficialSummaryCandidates(laterSequence, earlierSequence)).toBeLessThan(0);
    const keyA = candidate({ versionSourceKey: 'a' });
    const keyB = candidate({ versionSourceKey: 'b' });
    expect(compareOfficialSummaryCandidates(keyA, keyB)).toBeLessThan(0);
  });

  it('is a total order: antisymmetric, and 0 only for identical keys', () => {
    const all = [
      latestAction,
      earlierAction,
      noAction,
      candidate({ versionSequence: 3 }),
      candidate({ generatedAt: '2027-01-01T00:00:00.000Z' }),
    ];
    for (const left of all) {
      for (const right of all) {
        const forward = compareOfficialSummaryCandidates(left, right);
        const backward = compareOfficialSummaryCandidates(right, left);
        expect(Math.sign(forward) + Math.sign(backward)).toBe(0);
        if (left !== right) {
          expect(forward).not.toBe(0);
        }
      }
    }
  });

  it('gives the same order whatever the input order', () => {
    const all = [latestAction, earlierAction, noAction];
    const expected = all.toSorted(compareOfficialSummaryCandidates);
    expect(all.toReversed().toSorted(compareOfficialSummaryCandidates)).toEqual(expected);
  });
});

describe('parseCrsActionDate', () => {
  const recorded = loadStoredJson('summary-structured.json', 'structured');

  it('reads actionDate from the recorded crs structured value', () => {
    expect(parseCrsActionDate(recorded['crs'], 'hr-1-119 rh')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('throws on the recorded lsa structured value (no actionDate) and on a malformed date', () => {
    expect(() => parseCrsActionDate(recorded['lsa'], 'hb-1001-2026 x')).toThrow(
      WebStoredDataInvalidError,
    );
    expect(() => parseCrsActionDate({ actionDate: '07/04/2025' }, 'hr-1-119 rh')).toThrow(
      /summaries\.structured->'actionDate' of hr-1-119 rh/,
    );
  });
});
