import { describe, expect, it } from 'vitest';
import { SourceDataError } from '../../common/errors.js';
import { mapVoteMenu } from './map-vote-menu.js';
import { fixtureMenu, fixtureMenuXml, parseMenuXml } from './testing/fixture-votes.js';

function invariantOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof SourceDataError) {
      return error.invariant ?? '(no invariant)';
    }
    throw error;
  }
  throw new Error('expected a SourceDataError');
}

describe('mapVoteMenu on the recorded 119-2 menu', () => {
  const menu = mapVoteMenu(fixtureMenu(119, 2), { congress: 119, session: 2 });

  it('lists every entry in ascending vote-number order with its derived year', () => {
    expect(menu.sessionYear).toBe(2026);
    expect(menu.entries.map((entry) => [entry.voteNumber, entry.votedOn])).toEqual([
      [9, '2026-01-14'],
      [50, '2026-03-10'],
      [73, '2026-03-26'],
      [225, '2026-08-07'],
      [228, '2026-08-08'],
      [241, '2026-09-23'],
      [242, '2026-09-24'],
      [244, '2026-09-24'],
    ]);
  });

  it('reads padded numbers, tallies and titles', () => {
    const vote244 = menu.entries.find((entry) => entry.voteNumber === 244);
    expect(vote244).toMatchObject({
      isEnBloc: false,
      dataAvailable: true,
      yeas: 49,
      nays: 50,
      matters: [
        { issue: 'H.Con.Res. 89', question: 'On the Concurrent Resolution', result: 'Rejected' },
      ],
    });
    expect(vote244?.title.startsWith('H. Con. Res. 89;')).toBe(true);
  });

  it('flattens the mixed-content question of 242', () => {
    expect(menu.entries.find((entry) => entry.voteNumber === 242)?.matters).toEqual([
      { issue: 'S. 4668', question: 'On the Amendment S.Amdt. 6776', result: 'Agreed to' },
    ]);
  });

  it('keeps all 74 matters of the en bloc vote 225', () => {
    const enBloc = menu.entries.find((entry) => entry.voteNumber === 225);
    expect(enBloc?.isEnBloc).toBe(true);
    expect(enBloc?.matters).toHaveLength(74);
    expect(enBloc?.matters[0]).toEqual({
      issue: 'PN961-1',
      question: 'On the Nomination',
      result: 'Confirmed',
    });
  });
});

describe('mapVoteMenu on the recorded 116-2 menu', () => {
  const menu = mapVoteMenu(fixtureMenu(116, 2), { congress: 116, session: 2 });

  it('rolls the year over into January 2021', () => {
    const dates = Object.fromEntries(
      menu.entries.map((entry) => [entry.voteNumber, entry.votedOn]),
    );
    expect(dates).toEqual({
      1: '2020-01-06',
      216: '2020-10-23',
      288: '2020-12-21',
      289: '2020-12-21',
      290: '2020-12-30',
      291: '2021-01-01',
      292: '2021-01-01',
    });
  });

  it('marks the secret-session entry as having no data', () => {
    const secret = menu.entries.find((entry) => entry.voteNumber === 216);
    expect(secret).toMatchObject({ dataAvailable: false, matters: [], yeas: 0, nays: 0 });
    expect(menu.entries.filter((entry) => !entry.dataAvailable)).toHaveLength(1);
  });
});

describe('mapVoteMenu invariants', () => {
  it('accepts a session with no votes yet', () => {
    const text = fixtureMenuXml(119, 1).replace(/<votes>[\s\S]*<\/votes>/, '<votes/>');
    expect(mapVoteMenu(parseMenuXml(text), { congress: 119, session: 1 }).entries).toEqual([]);
  });

  it('rejects a menu for another session', () => {
    expect(invariantOf(() => mapVoteMenu(fixtureMenu(119, 2), { congress: 119, session: 1 }))).toBe(
      'session-identity-mismatch',
    );
  });

  it('rejects a congress_year that disagrees with congress/session', () => {
    const text = fixtureMenuXml(119, 2).replace(
      '<congress_year>2026</congress_year>',
      '<congress_year>2025</congress_year>',
    );
    expect(invariantOf(() => mapVoteMenu(parseMenuXml(text), { congress: 119, session: 2 }))).toBe(
      'congress-year-mismatch',
    );
  });

  it('rejects a number listed twice', () => {
    const text = fixtureMenuXml(119, 2).replace(
      '<vote_number>00242</vote_number>',
      '<vote_number>00244</vote_number>',
    );
    expect(invariantOf(() => mapVoteMenu(parseMenuXml(text), { congress: 119, session: 2 }))).toBe(
      'duplicate-vote-number',
    );
  });

  it('rejects an entry with neither question/result nor en_bloc', () => {
    const text = fixtureMenuXml(119, 2).replace('<result>Rejected</result>', '');
    expect(invariantOf(() => mapVoteMenu(parseMenuXml(text), { congress: 119, session: 2 }))).toBe(
      'menu-entry-shape',
    );
  });

  it('rejects an impossible date', () => {
    const text = fixtureMenuXml(119, 2).replace(
      '<vote_date>24-Sep</vote_date>',
      '<vote_date>31-Sep</vote_date>',
    );
    expect(invariantOf(() => mapVoteMenu(parseMenuXml(text), { congress: 119, session: 2 }))).toBe(
      'invalid-menu-date',
    );
  });
});
