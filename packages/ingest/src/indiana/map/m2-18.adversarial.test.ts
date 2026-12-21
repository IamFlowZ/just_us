/** M2-18 tester round (Indiana mappers): latest action on HB 1001, URL matrix, website_url fallback order. */
import { describe, expect, it } from 'vitest';
import { toBillRecordFromApi } from '../records/api-bill-record.js';
import { NO_PREVIOUS_RESOLUTIONS } from '../resolve/resolve-vote-positions.js';
import {
  RECORDED_AT,
  recordedCurrentPeople,
  recordedDigestEdgeBill,
  recordedDirectory,
} from '../test-support/recorded-fixtures.js';
import { mapBillRecord } from './map-bill.js';
import { mapPerson } from './map-person.js';

const CONTEXT = {
  sessionId: '11111111-1111-4111-8111-111111111111',
  sessionIdentifier: '2026',
  directory: recordedDirectory(),
  previous: NO_PREVIOUS_RESOLUTIONS,
} as const;

function bundle(
  identifier: string,
  edit: (r: ReturnType<typeof toBillRecordFromApi>) => ReturnType<typeof toBillRecordFromApi> = (
    r,
  ) => r,
) {
  const mapped = mapBillRecord(
    edit(toBillRecordFromApi(recordedDigestEdgeBill(identifier as 'HB 1001'), RECORDED_AT)),
    CONTEXT,
  );
  if (!mapped.ok) throw new Error(mapped.error.message);
  return mapped.value;
}

describe('Indiana latest action (recorded HB 1001, orders not in date order)', () => {
  it('equals the newest acted_on among actions; ties go to the highest sequence', () => {
    const { bill, actions } = bundle('HB 1001');
    const newestDate = actions
      .map((a) => a.actedOn)
      .sort()
      .at(-1);
    expect(bill.latestActionOn).toBe(newestDate);
    const sameDay = actions.filter((a) => a.actedOn === newestDate);
    const winner = sameDay.reduce((a, b) => (b.sequence > a.sequence ? b : a));
    expect(bill.latestActionText).toBe(winner.description);
  });
  it('introduced_on is still the first action by order', () => {
    const { bill, actions } = bundle('HB 1001');
    expect(bill.introducedOn).toBe(actions[0]?.actedOn);
  });
  it('shuffling the upstream action order does not change the latest action', () => {
    const base = bundle('HB 1001');
    const shuffled = bundle('HB 1001', (record) => ({
      ...record,
      actions: [...record.actions].reverse(),
    }));
    // order values are kept per action, so the mapped latest is order-based and must still be the newest date
    expect(shuffled.bill.latestActionOn).toBe(base.bill.latestActionOn);
  });
});

const REJECT: ReadonlyArray<readonly [string, string]> = [
  ['javascript', 'javascript:alert(1)'],
  ['data', 'data:text/plain,x'],
  ['ftp', 'ftp://example.org/x'],
  ['protocol-relative', '//example.org/x'],
  ['relative', '/x/y'],
  ['glued', 'https://a.orghttps://b.org/x'],
  ['uppercase javascript', 'JAVASCRIPT:alert(1)'],
];

const foundBaird = recordedCurrentPeople().find((p) => p.name === 'Beau Baird');
if (foundBaird === undefined) throw new Error('fixture lost Beau Baird');
const baird: NonNullable<typeof foundBaird> = foundBaird;
function draftOf(person: typeof baird) {
  const mapped = mapPerson(person, 'current');
  if (mapped.kind !== 'legislator') throw new Error('skipped');
  return mapped.draft;
}

describe('Indiana person URLs matrix', () => {
  it.each(REJECT)('image %s → null + one rejected-url issue without the URL text', (_n, bad) => {
    const draft = draftOf({ ...baird, image: bad });
    expect(draft.row.imageUrl).toBeNull();
    const issues = draft.issues.filter((i) => i.kind === 'rejected-url');
    expect(issues).toHaveLength(1);
    expect(JSON.stringify(issues)).not.toContain('alert');
    expect(JSON.stringify(issues)).not.toContain('/x');
  });
  it.each([
    ['http', 'http://example.org/a.jpg', 'http://example.org/a.jpg'],
    ['uppercase scheme', 'HTTPS://example.org/a.jpg', 'HTTPS://example.org/a.jpg'],
    ['padded', ' https://example.org/a.jpg ', 'https://example.org/a.jpg'],
    ['IDN', 'https://bücher.example.org/a.jpg', 'https://bücher.example.org/a.jpg'],
  ])('image %s accepted', (_n, given, stored) => {
    const draft = draftOf({ ...baird, image: given });
    expect(draft.row.imageUrl).toBe(stored);
    expect(draft.issues.filter((i) => i.kind === 'rejected-url')).toEqual([]);
  });
  it('website_url fallback order: newest good IGA page, else older IGA page, else first good other link', () => {
    const links = [
      { url: 'javascript:alert(1)', note: '' },
      { url: 'https://caucus.example.org/', note: '' },
      { url: 'https://iga.in.gov/legislative/2026/legislators/x', note: '' },
      { url: 'https://iga.in.gov/legislative/2024/legislators/x', note: '' },
    ];
    expect(draftOf({ ...baird, links }).row.websiteUrl).toBe(
      'https://iga.in.gov/legislative/2026/legislators/x',
    );
    const glued = [
      { ...links[0] },
      links[1],
      { url: 'https://iga.in.gov/legislative/2026/legislators/xhttps://y.org', note: '' },
      links[3],
    ] as typeof links;
    expect(draftOf({ ...baird, links: glued }).row.websiteUrl).toBe(
      'https://iga.in.gov/legislative/2024/legislators/x',
    );
    const onlyOthers = [links[0], { url: 'ftp://x.org/', note: '' }, links[1]] as typeof links;
    const d = draftOf({ ...baird, links: onlyOthers });
    expect(d.row.websiteUrl).toBe('https://caucus.example.org/');
    expect(d.issues.filter((i) => i.kind === 'rejected-url')).toHaveLength(2);
    const none = draftOf({ ...baird, links: [links[0] as (typeof links)[number]] });
    expect(none.row.websiteUrl).toBeNull();
  });
});
