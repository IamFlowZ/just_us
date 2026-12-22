/**
 * M2-23 (tester): the seat-date note renders exactly once on a serving page, directly after the
 * details list that holds "In this seat since", and not at all on incoming, former or seatless pages.
 */
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { SEAT_DATE_NOTE } from '@/server/legislator-copy';
import { toLegislatorPageModel } from '@/server/legislator-page-model';
import type { LegislatorTermView } from '@/server/read-models/legislator-page-view';
import { loadLegislatorFixture } from '@/testing/legislator-page-fixtures';
import { renderAstroComponent } from '@/testing/render-astro';
import LegislatorProfile from './legislator-profile.astro';

const CD4 = { code: 'IN-CD-04', name: "Indiana's 4th congressional district", number: 4 };
const term = (startOn: string, endOn: string | null): LegislatorTermView => ({
  chamber: 'house',
  party: 'Republican',
  startOn,
  endOn,
  district: CD4,
});

async function renderFor(terms: readonly LegislatorTermView[], asOf: string): Promise<Document> {
  const model = toLegislatorPageModel({ ...loadLegislatorFixture('andre-carson'), terms }, asOf);
  const html = await renderAstroComponent(LegislatorProfile, { model });
  return new JSDOM(html).window.document;
}

const noteCount = (document: Document): number =>
  [...document.querySelectorAll('p')].filter((p) => p.textContent?.trim() === SEAT_DATE_NOTE)
    .length;

describe('seat-date note rendering', () => {
  it('serving: once, right after the details list, which holds the chained date', async () => {
    const document = await renderFor(
      [
        term('2023-01-03', '2025-01-02'),
        term('2025-01-03', '2027-01-02'),
        term('2027-01-03', null),
      ],
      '2027-01-04',
    );
    expect(noteCount(document)).toBe(1);
    const since = [...document.querySelectorAll('dt')].find(
      (dt) => dt.textContent?.trim() === 'In this seat since:',
    );
    expect(since?.nextElementSibling?.querySelector('time')?.getAttribute('datetime')).toBe(
      '2023-01-03',
    );
    const list = since?.closest('dl');
    expect(list?.nextElementSibling?.tagName).toBe('P');
    expect(list?.nextElementSibling?.textContent?.trim()).toBe(SEAT_DATE_NOTE);
    expect(document.body.textContent).not.toContain('earliest date in our records');
  });

  it('incoming, former and seatless: no note', async () => {
    for (const [terms, asOf] of [
      [[term('2027-01-03', null)], '2026-12-19'],
      [[term('2019-01-03', '2021-01-02')], '2026-12-19'],
      [[], '2026-12-19'],
    ] as const) {
      const document = await renderFor(terms, asOf);
      expect(noteCount(document)).toBe(0);
      expect(document.body.textContent).not.toContain('without a break');
    }
  });
});
