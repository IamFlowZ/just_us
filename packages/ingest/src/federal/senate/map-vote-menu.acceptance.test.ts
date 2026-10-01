/**
 * Independent acceptance tests for card M1-05's second acceptance criterion: "Menu parsing handles
 * the missing year (derive from congress/session), padded vs unpadded vote numbers, and
 * mixed-content <question>." Derived from docs/design/M1-05-senate-votes.md §3.4/§3.6 and the
 * card's adversarial-XML list, against the recorded menu fixtures (119-2, 116-2), not from the
 * implementer's own map-vote-menu.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { mapVoteMenu, type SenateVoteMenu } from './map-vote-menu.js';
import { parseVoteNumber } from './menu-dates.js';
import { type SenateXmlInvariant, senateInvariantError } from './senate-xml-invariants.js';
import { SourceDataError } from './support/ingest-errors.js';
import { fixtureMenu, fixtureMenuXml, parseMenuXml } from './testing/fixture-votes.js';
import type { VoteMenuDocument } from './vote-menu-schema.js';

/** Runs `fn`, expects it to throw a `SourceDataError`, and returns its `invariant`. */
function invariantThrownBy(fn: () => unknown): SenateXmlInvariant {
  try {
    fn();
  } catch (error) {
    if (error instanceof SourceDataError) {
      return error.invariant as SenateXmlInvariant;
    }
    throw error;
  }
  throw new Error('expected mapVoteMenu to throw a SourceDataError, but it returned normally');
}

describe('mapVoteMenu: missing year is derived from congress/session', () => {
  it('119-2 (no January rollover): every entry gets sessionYear 2026 from congress_year, not the printed date', () => {
    const menu = mapVoteMenu(fixtureMenu(119, 2), { congress: 119, session: 2 });
    expect(menu.sessionYear).toBe(2026);
    const byNumber = new Map(menu.entries.map((entry) => [entry.voteNumber, entry.votedOn]));
    expect(byNumber.get(9)).toBe('2026-01-14');
    expect(byNumber.get(244)).toBe('2026-09-24');
  });

  it('116-2: the January rollover increments the year once the month drops from December', () => {
    const menu = mapVoteMenu(fixtureMenu(116, 2), { congress: 116, session: 2 });
    expect(menu.sessionYear).toBe(2020);
    const byNumber = new Map(menu.entries.map((entry) => [entry.voteNumber, entry.votedOn]));
    expect(byNumber.get(288)).toBe('2020-12-21');
    expect(byNumber.get(290)).toBe('2020-12-30');
    // The rollover: 'Dec' (month 11) -> 'Jan' (month 0) is a drop, so the year advances.
    expect(byNumber.get(291)).toBe('2021-01-01');
    expect(byNumber.get(292)).toBe('2021-01-01');
    // Confirmed against the recorded detail: vote_119... no, 116-2-00292's own <vote_date> says
    // "January 1, 2021", which is exactly what the menu-only derivation must reproduce.
  });

  it('entries are returned in ascending vote-number order even though the menu lists them newest first', () => {
    const menu = mapVoteMenu(fixtureMenu(116, 2), { congress: 116, session: 2 });
    const numbers = menu.entries.map((entry) => entry.voteNumber);
    expect(numbers).toEqual([...numbers].toSorted((a, b) => a - b));
  });
});

describe('mapVoteMenu: padded vs unpadded vote numbers', () => {
  it('parseVoteNumber treats the padded menu form and an unpadded form as the same number', () => {
    expect(parseVoteNumber('00244')).toBe(244);
    expect(parseVoteNumber('244')).toBe(244);
    expect(parseVoteNumber('00244')).toBe(parseVoteNumber('244'));
  });

  it('the menu stores vote_number zero-padded on disk, but mapVoteMenu exposes a plain number', () => {
    expect(fixtureMenuXml(119, 2)).toContain('<vote_number>00244</vote_number>');
    const menu = mapVoteMenu(fixtureMenu(119, 2), { congress: 119, session: 2 });
    expect(menu.entries.some((entry) => entry.voteNumber === 244)).toBe(true);
  });
});

describe('mapVoteMenu: mixed-content <question>', () => {
  it('flattens a <question> that mixes text with a <measure> child element (vote 242)', () => {
    const menu = mapVoteMenu(fixtureMenu(119, 2), { congress: 119, session: 2 });
    const entry = menu.entries.find((candidate) => candidate.voteNumber === 242);
    expect(entry?.matters).toEqual([
      { issue: 'S. 4668', question: 'On the Amendment S.Amdt. 6776', result: 'Agreed to' },
    ]);
  });

  it('leaves a plain-string <question> (no mixed content) unchanged, just trimmed', () => {
    const menu = mapVoteMenu(fixtureMenu(119, 2), { congress: 119, session: 2 });
    const entry = menu.entries.find((candidate) => candidate.voteNumber === 244);
    expect(entry?.matters[0]?.question).toBe('On the Concurrent Resolution');
  });
});

describe('mapVoteMenu: secret-session entries (data_available="no")', () => {
  it('116-2-00216 is marked unavailable with no matters and zero tallies, never treated as en bloc', () => {
    const menu = mapVoteMenu(fixtureMenu(116, 2), { congress: 116, session: 2 });
    const secret = menu.entries.find((entry) => entry.voteNumber === 216);
    expect(secret).toMatchObject({
      dataAvailable: false,
      isEnBloc: false,
      matters: [],
      yeas: 0,
      nays: 0,
    });
    // Its menu date is still derived normally: absence of data does not mean absence of a date.
    expect(secret?.votedOn).toBe('2020-10-23');
  });
});

describe('mapVoteMenu: adversarial XML (constructed edits of a parsed fixture)', () => {
  const base = fixtureMenu(119, 2);

  it('congress_year mismatched against sessionYear(congress, session) fails loudly', () => {
    const edited: VoteMenuDocument = {
      vote_summary: { ...base.vote_summary, congress_year: '1999' },
    };
    expect(invariantThrownBy(() => mapVoteMenu(edited, { congress: 119, session: 2 }))).toBe(
      'congress-year-mismatch',
    );
  });

  it('session mismatched against the request fails loudly (session-identity-mismatch)', () => {
    expect(invariantThrownBy(() => mapVoteMenu(base, { congress: 119, session: 1 }))).toBe(
      'session-identity-mismatch',
    );
  });

  it('a duplicated vote_number in one menu fails loudly, never silently keeping the first or last', () => {
    const votes = base.vote_summary.votes;
    if (votes === '') {
      throw new Error('fixture menu unexpectedly has no votes');
    }
    const [first] = votes.vote;
    if (first === undefined) {
      throw new Error('fixture menu unexpectedly has no first vote');
    }
    const edited: VoteMenuDocument = {
      vote_summary: { ...base.vote_summary, votes: { vote: [first, first] } },
    };
    expect(invariantThrownBy(() => mapVoteMenu(edited, { congress: 119, session: 2 }))).toBe(
      'duplicate-vote-number',
    );
  });

  it('a menu entry with neither question/result nor en_bloc, and NOT marked unavailable, fails loudly', () => {
    // This is the "impossible state" the schema alone cannot rule out: question/result are only
    // .optional() so that en_bloc and secret-session entries can omit them, but an ordinary entry
    // missing both is adversarial, not a documented shape.
    const votes = base.vote_summary.votes;
    if (votes === '') {
      throw new Error('fixture menu unexpectedly has no votes');
    }
    const [first] = votes.vote;
    if (first === undefined) {
      throw new Error('fixture menu unexpectedly has no first vote');
    }
    const { question: _question, result: _result, ...withoutShape } = first;
    const edited: VoteMenuDocument = {
      vote_summary: { ...base.vote_summary, votes: { vote: [withoutShape] } },
    };
    expect(invariantThrownBy(() => mapVoteMenu(edited, { congress: 119, session: 2 }))).toBe(
      'menu-entry-shape',
    );
  });

  it('not-well-formed XML (an unclosed element) is rejected before mapVoteMenu ever sees it', () => {
    const xml = fixtureMenuXml(119, 2).replace('</vote_summary>', '');
    expect(() => parseMenuXml(xml)).toThrow(/not well-formed/i);
  });

  it("votes: '' (a session before its first vote) maps to zero entries, not an error", () => {
    const edited: VoteMenuDocument = {
      vote_summary: { ...base.vote_summary, votes: '' },
    };
    const menu: SenateVoteMenu = mapVoteMenu(edited, { congress: 119, session: 2 });
    expect(menu.entries).toEqual([]);
  });

  it('senateInvariantError is the exact constructor mapVoteMenu throws (sanity check on the helper)', () => {
    const error = senateInvariantError({
      entity: 'senate-vote-menu',
      key: 'menu 119-2',
      invariant: 'congress-year-mismatch',
      detail: 'test',
    });
    expect(error.invariant).toBe('congress-year-mismatch');
    expect(error.source).toBe('senate.gov');
  });
});
