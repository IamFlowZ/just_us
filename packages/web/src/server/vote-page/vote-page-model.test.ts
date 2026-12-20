import { describe, expect, it } from 'vitest';
import {
  ALL_PAGE_TYPES_BUILT,
  NO_PAGE_TYPES_BUILT,
} from '../../testing/published-links-for-tests.js';
import { loadVoteFixture, VOTE_FIXTURE_NAMES } from '../../testing/vote-fixtures.js';
import type { VotePageView } from '../read-models/vote-page-view.js';
import { buildVoteFacts, toVotePageModel } from './vote-page-model.js';

describe('buildVoteFacts', () => {
  it('gives chamber, date and time in Indiana, and roll call in its session; House has no kind', () => {
    expect(buildVoteFacts(loadVoteFixture('us-house-119-2-100'))).toEqual([
      { term: 'Chamber', detail: 'U.S. House' },
      {
        term: 'Date',
        detail: 'March 25, 2026, 3:22 PM Eastern time',
        dateTime: '2026-03-25T19:22:00.000Z',
      },
      { term: 'Roll call', detail: 'Roll call 100 in the 2nd session of the 119th Congress' },
    ]);
  });

  it('adds the kind of vote when it is known, and names the Indiana session', () => {
    expect(buildVoteFacts(loadVoteFixture('in-2026-house-403'))).toEqual([
      { term: 'Chamber', detail: 'Indiana House of Representatives' },
      {
        term: 'Date',
        detail: 'February 27, 2026, 10:20 AM Eastern time',
        dateTime: loadVoteFixture('in-2026-house-403').votedAt,
      },
      { term: 'Roll call', detail: 'Roll call 403 of the 2026 Regular Session' },
      { term: 'Kind of vote', detail: 'Conference committee report' },
    ]);
    expect(buildVoteFacts(loadVoteFixture('us-senate-119-1-00546'))).toContainEqual({
      term: 'Kind of vote',
      detail: 'Cloture (a vote to end debate)',
    });
    // Indiana 'other' (F9): omitted.
    expect(buildVoteFacts(loadVoteFixture('in-2026-house-8')).map((fact) => fact.term)).toEqual([
      'Chamber',
      'Date',
      'Roll call',
    ]);
  });

  it('uses Eastern daylight time in summer and standard time in winter', () => {
    const summer = loadVoteFixture('us-house-119-2-243');
    expect(buildVoteFacts(summer)[1]?.detail).toBe('July 15, 2026, 4:43 PM Eastern time');
    const winter = loadVoteFixture('us-house-119-1-2');
    expect(buildVoteFacts(winter)[1]?.detail).toBe('January 3, 2025, 2:33 PM Eastern time');
  });

  it('falls back to the legislative date when there is no time', () => {
    const view: VotePageView = { ...loadVoteFixture('us-house-119-2-100'), votedAt: null };
    expect(buildVoteFacts(view)[1]).toEqual({
      term: 'Date',
      detail: 'March 25, 2026',
      dateTime: '2026-03-25',
    });
  });

  it('says when an Indiana vote has no roll-call number', () => {
    const view = loadVoteFixture('in-2026-house-403');
    const hashed: VotePageView = { ...view, routeKey: { ...view.routeKey, rollCallNumber: null } };
    expect(buildVoteFacts(hashed)[2]).toEqual({
      term: 'Roll call',
      detail: 'No roll call number in the official record',
    });
  });
});

describe('toVotePageModel', () => {
  it.each(VOTE_FIXTURE_NAMES)(
    '%s: one row per position, and the same model for the same view',
    (name) => {
      const view = loadVoteFixture(name);
      const model = toVotePageModel(view, NO_PAGE_TYPES_BUILT);
      expect(model.positions.rows).toHaveLength(view.positions.length);
      expect(toVotePageModel(view, NO_PAGE_TYPES_BUILT)).toEqual(model);
      expect(model.officialRecord).not.toBeNull();
    },
  );

  it('composes the en bloc page: heading, subject, document list, official record', () => {
    const model = toVotePageModel(loadVoteFixture('us-senate-119-1-00546'), ALL_PAGE_TYPES_BUILT);
    expect(model.heading).toBe('On the Cloture Motion: 107 nominations voted on together');
    expect(model.subject.kind).toBe('several-documents');
    expect(model.documentList?.items).toHaveLength(107);
    expect(model.officialRecord).toEqual({
      href: 'https://www.senate.gov/legislative/LIS/roll_call_votes/vote1191/vote_119_1_00546.htm',
      text: 'Official roll call from the U.S. Senate',
      sourceText: 'Source: U.S. Senate',
    });
    expect(model.description).toContain('Result: Cloture Motion Agreed to.');
  });

  it('formats the same whatever the host time zone (run under TZ=Asia/Kolkata too)', () => {
    const model = toVotePageModel(loadVoteFixture('us-senate-119-2-00244'), NO_PAGE_TYPES_BUILT);
    expect(model.facts[1]?.detail).toBe('September 24, 2026, 1:45 PM Eastern time');
  });
});
