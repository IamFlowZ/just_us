import { describe, expect, it } from 'vitest';
import { loadVoteFixture } from '../../testing/vote-fixtures.js';
import type { VotePageView } from '../read-models/vote-page-view.js';
import { buildVoteResult, endSentence, RESULT_COPY, toResultText } from './vote-totals.js';

describe('toResultText', () => {
  it("writes Indiana's pass/fail as Passed/Failed (F10)", () => {
    const passed = loadVoteFixture('in-2026-house-403');
    expect(passed.result).toBe('pass');
    expect(toResultText(passed)).toBe('Passed');
    expect(toResultText({ ...passed, result: 'fail', passed: false })).toBe('Failed');
  });

  it('keeps federal wording verbatim, and Indiana wording when passed is unknown', () => {
    expect(toResultText(loadVoteFixture('us-senate-119-2-00244'))).toBe(
      'Concurrent Resolution Rejected',
    );
    expect(toResultText(loadVoteFixture('us-house-119-1-2'))).toBe('Johnson (LA)');
    expect(toResultText({ ...loadVoteFixture('in-2026-house-8'), passed: null })).toBe('pass');
  });
});

describe('buildVoteResult', () => {
  it('shows chamber-wide federal totals with Present even at 0, and says whose totals they are', () => {
    const result = buildVoteResult(loadVoteFixture('us-house-119-2-100'));
    expect(result).toEqual({
      resultText: 'Failed',
      resultSentence: 'Result: Failed.',
      totals: [
        { label: 'Yes', count: 207 },
        { label: 'No', count: 214 },
        { label: 'Present', count: 0 },
        { label: 'Did not vote', count: 11 },
      ],
      noCountText: null,
      totalsScopeNote: 'These totals count the whole U.S. House.',
      majorityRequired: 'Simple majority (1/2)',
      majorityRequiredSentence: 'Majority required: Simple majority (1/2).',
      tieBreakText: null,
    });
    expect(buildVoteResult(loadVoteFixture('us-senate-119-2-00244')).totalsScopeNote).toBe(
      'These totals count the whole U.S. Senate.',
    );
  });

  it('replaces the totals with a sentence on the Speaker election (all counts 0, candidates named)', () => {
    const result = buildVoteResult(loadVoteFixture('us-house-119-1-2'));
    expect(result.totals).toEqual([]);
    expect(result.noCountText).toBe(RESULT_COPY.noCount);
    expect(result.totalsScopeNote).toBeNull();
    expect(result.resultSentence).toBe('Result: Johnson (LA).');
  });

  it('keeps zero totals when nobody named a candidate (no positions recorded)', () => {
    const view = loadVoteFixture('us-house-119-1-2');
    const empty: VotePageView = { ...view, positions: [] };
    expect(buildVoteResult(empty).totals).toHaveLength(4);
    expect(buildVoteResult(empty).noCountText).toBeNull();
  });

  it('splits Indiana excused from did not vote when the positions agree with the counts (F8)', () => {
    const result = buildVoteResult(loadVoteFixture('in-2026-house-403'));
    expect(result.totals).toEqual([
      { label: 'Yes', count: 67 },
      { label: 'No', count: 25 },
      { label: 'Excused', count: 7 },
      { label: 'Did not vote', count: 1 },
    ]);
    expect(result.majorityRequired).toBeNull();
    expect(result.majorityRequiredSentence).toBeNull();
    expect(result.totalsScopeNote).toBe(
      'These totals count the whole Indiana House of Representatives.',
    );
  });

  it('falls back to the four stored counts with a combined label when they disagree', () => {
    const view = loadVoteFixture('in-2026-house-403');
    const disagreeing: VotePageView = { ...view, positions: view.positions.slice(1) };
    expect(buildVoteResult(disagreeing).totals).toEqual([
      { label: 'Yes', count: 67 },
      { label: 'No', count: 25 },
      { label: RESULT_COPY.didNotVoteIncludingExcused, count: 8 },
    ]);
  });

  it('shows Indiana Present only when it is not zero', () => {
    const view = loadVoteFixture('in-2026-senate-12');
    const withPresent: VotePageView = { ...view, counts: { ...view.counts, present: 2 } };
    expect(buildVoteResult(withPresent).totals.map((total) => total.label)).toEqual([
      'Yes',
      'No',
      'Present',
      RESULT_COPY.didNotVoteIncludingExcused,
    ]);
    expect(buildVoteResult(view).totals.map((total) => total.label)).toEqual([
      'Yes',
      'No',
      'Excused',
      'Did not vote',
    ]);
  });

  it("states the Vice President's tie-break with the recorded wording (F14)", () => {
    const view = loadVoteFixture('us-senate-119-2-00009');
    expect(buildVoteResult(view).tieBreakText).toBe(
      'The vote was tied. The Vice President of the United States broke the tie by voting yes.',
    );
    const nay: VotePageView = {
      ...view,
      tieBreaker: { byWhom: 'The Vice President', option: 'no' },
    };
    expect(buildVoteResult(nay).tieBreakText).toBe(
      'The vote was tied. The Vice President broke the tie by voting no.',
    );
  });

  it('prints an unknown majority requirement verbatim', () => {
    const view = { ...loadVoteFixture('us-house-119-2-100'), majorityRequirement: 'QUORUM' };
    expect(buildVoteResult(view).majorityRequiredSentence).toBe('Majority required: QUORUM.');
  });
});

describe('endSentence', () => {
  it('adds a period only when the text does not end a sentence', () => {
    expect(endSentence('Result: Failed')).toBe('Result: Failed.');
    expect(endSentence('Result: Point of Order Well Taken.')).toBe(
      'Result: Point of Order Well Taken.',
    );
  });
});
