import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLIENT_FIXTURES_DIRECTORY } from '../test-support/recorded-fixtures.js';
import { buildBillsUrl, buildJurisdictionUrl, buildPeopleUrl, formatUpdatedSince } from './urls.js';

/** The request URLs the recorder wrote (recorded through these same builders on 2026-09-27). */
const RECORDED_URLS: readonly string[] = readdirSync(CLIENT_FIXTURES_DIRECTORY)
  .filter((file) => file.endsWith('.json'))
  .map((file) => {
    const exchange: { request: { url: string } } = JSON.parse(
      readFileSync(join(CLIENT_FIXTURES_DIRECTORY, file), 'utf8'),
    );
    return exchange.request.url;
  });

const BILL_INCLUDES =
  'include=sponsorships&include=abstracts&include=other_titles&include=other_identifiers&include=actions&include=sources&include=documents&include=versions&include=votes';
const JURISDICTION = 'jurisdiction=ocd-jurisdiction%2Fcountry%3Aus%2Fstate%3Ain%2Fgovernment';

describe('Open States URL builders', () => {
  it('builds the jurisdiction URL with the legislative_sessions include', () => {
    const url = buildJurisdictionUrl().href;
    expect(url).toBe(
      'https://v3.openstates.org/jurisdictions/ocd-jurisdiction/country:us/state:in/government?include=legislative_sessions',
    );
    expect(RECORDED_URLS).toContain(url);
  });

  it('builds a full-session bills page with every include repeated in a fixed order', () => {
    const url = buildBillsUrl({ kind: 'session', session: '2026' }, 2).href;
    expect(url).toBe(
      `https://v3.openstates.org/bills?${JURISDICTION}&session=2026&sort=updated_desc&${BILL_INCLUDES}&per_page=20&page=2`,
    );
    expect(RECORDED_URLS).toContain(url);
    expect(RECORDED_URLS).toContain(buildBillsUrl({ kind: 'session', session: '2026' }, 1).href);
  });

  it('repeats identifier= once per bill, in request order, before the sort', () => {
    const url = buildBillsUrl(
      { kind: 'identifiers', session: '2026', identifiers: ['HB 1065', 'HB 1032', 'SB 164'] },
      1,
    ).href;
    expect(url).toBe(
      `https://v3.openstates.org/bills?${JURISDICTION}&session=2026&identifier=HB+1065&identifier=HB+1032&identifier=SB+164&sort=updated_desc&${BILL_INCLUDES}&per_page=20&page=1`,
    );
    expect(RECORDED_URLS).toContain(url);
  });

  it('sends updated_since with seconds precision and a percent-encoded +00:00 offset', () => {
    const url = buildBillsUrl(
      { kind: 'updated-since', session: '2026', updatedSince: new Date('2026-09-21T00:00:00Z') },
      1,
    );
    expect(url.search).toContain('updated_since=2026-09-21T00%3A00%3A00%2B00%3A00');
    expect(url.searchParams.get('updated_since')).toBe('2026-09-21T00:00:00+00:00');
    expect(RECORDED_URLS).toContain(url.href);
  });

  it('sends action_since as a plain date', () => {
    const url = buildBillsUrl(
      { kind: 'action-since', session: '2026', actionSince: '2026-03-12' },
      1,
    );
    expect(url.searchParams.get('action_since')).toBe('2026-03-12');
    expect(RECORDED_URLS).toContain(url.href);
  });

  it('builds current-people pages by jurisdiction and former members by repeated id= without it', () => {
    const current = buildPeopleUrl({ kind: 'current' }, 4).href;
    expect(current).toBe(
      `https://v3.openstates.org/people?${JURISDICTION}&include=other_names&include=other_identifiers&include=links&per_page=50&page=4`,
    );
    expect(RECORDED_URLS).toContain(current);
    const byId = buildPeopleUrl(
      { kind: 'ids', ids: ['ocd-person/85c3a6e4-8292-4e3f-a8f4-475aede6b9d6'] },
      1,
    );
    expect(byId.searchParams.has('jurisdiction')).toBe(false);
    expect(RECORDED_URLS).toContain(byId.href);
    const two = buildPeopleUrl({ kind: 'ids', ids: ['ocd-person/a', 'ocd-person/b'] }, 1);
    expect(two.searchParams.getAll('id')).toEqual(['ocd-person/a', 'ocd-person/b']);
  });

  it('formats updated_since from any instant at seconds precision in UTC', () => {
    expect(formatUpdatedSince(new Date('2026-09-25T00:00:00Z'))).toBe('2026-09-25T00:00:00+00:00');
    expect(formatUpdatedSince(new Date('2026-09-25T03:04:05.678-04:00'))).toBe(
      '2026-09-25T07:04:05+00:00',
    );
    expect(() => formatUpdatedSince(new Date('not a date'))).toThrow(RangeError);
  });

  it('rejects out-of-range batches, pages and dates as programmer errors', () => {
    const tooMany = Array.from({ length: 21 }, (_, index) => `HB ${1001 + index}`);
    expect(() =>
      buildBillsUrl({ kind: 'identifiers', session: '2026', identifiers: [] }, 1),
    ).toThrow(RangeError);
    expect(() =>
      buildBillsUrl({ kind: 'identifiers', session: '2026', identifiers: tooMany }, 1),
    ).toThrow(RangeError);
    expect(() => buildPeopleUrl({ kind: 'ids', ids: [] }, 1)).toThrow(RangeError);
    const fiftyOne = Array.from({ length: 51 }, (_, index) => `ocd-person/${index}`);
    expect(() => buildPeopleUrl({ kind: 'ids', ids: fiftyOne }, 1)).toThrow(RangeError);
    expect(() =>
      buildBillsUrl({ kind: 'action-since', session: '2026', actionSince: '2026-3-12' }, 1),
    ).toThrow(RangeError);
    expect(() => buildBillsUrl({ kind: 'session', session: '2026' }, 0)).toThrow(RangeError);
    expect(() => buildPeopleUrl({ kind: 'current' }, 1.5)).toThrow(RangeError);
  });
});
