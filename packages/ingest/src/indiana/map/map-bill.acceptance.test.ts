/**
 * Acceptance tests for AC3 ("Bills with sponsorships (role = author/coauthor/sponsor/cosponsor,
 * chamber), actions, versions (PDF links), and votes; children replaced as sets by natural keys")
 * over the pure mapBillRecord layer, using the three real recorded bills (HB 1065, HB 1032, SB 164)
 * plus targeted constructed DTOs for branches the trimmed fixtures do not exercise (a version with
 * two PDF print links, and every failure path).
 */
import { describe, expect, it } from 'vitest';
import type { OpenStatesBillDto } from '../client/dtos.js';
import { toBillRecordFromApi } from '../records/api-bill-record.js';
import type { OpenStatesRawEnvelope } from '../records/bill-record.js';
import { bundleOf, withRegeneratedUuids } from '../test-support/bill-bundles.js';
import { recordedBill, recordedDirectory } from '../test-support/recorded-fixtures.js';
import { mapBillRecord } from './map-bill.js';

const SESSION_ID = '11111111-1111-1111-1111-111111111111';
const REAL_DIRECTORY = recordedDirectory();

function baseBillDto(overrides: Partial<OpenStatesBillDto> = {}): OpenStatesBillDto {
  return {
    id: 'ocd-bill/00000000-0000-0000-0000-000000000000',
    session: '2026',
    identifier: 'HB 9001',
    title: 'A test bill',
    from_organization: { id: 'org-house', name: 'House', classification: 'lower' },
    classification: ['bill'],
    subject: [],
    updated_at: '2026-01-01T00:00:00.000Z',
    openstates_url: 'https://openstates.org/in/bills/2026/HB9001/',
    abstracts: [],
    sources: [],
    sponsorships: [],
    actions: [
      {
        id: 'a1',
        organization: { id: 'org-house', name: 'House', classification: 'lower' },
        description: 'First reading',
        date: '2026-01-05',
        classification: [],
        order: 1,
      },
    ],
    versions: [],
    votes: [],
    ...overrides,
  };
}

describe('mapBillRecord: real bills (AC3)', () => {
  it('maps HB 1065: identifier, slug, chamber of origin, and sponsorship chamber by Indiana role rules', () => {
    const bundle = bundleOf(recordedBill('HB 1065'), SESSION_ID, { directory: REAL_DIRECTORY });

    expect(bundle.bill.billType).toBe('hb');
    expect(bundle.bill.number).toBe(1065);
    expect(bundle.bill.identifier).toBe('HB 1065');
    expect(bundle.bill.slug).toBe('hb-1065-2026');
    expect(bundle.bill.chamber).toBe('house');
    expect(bundle.bill.source).toBe('openstates');
    expect(bundle.bill.sessionId).toBe(SESSION_ID);

    const author = bundle.sponsorships.find((sponsorship) => sponsorship.role === 'author');
    expect(author?.chamber).toBe('house'); // author/coauthor: chamber of origin
    expect(author?.isPrimary).toBe(true);

    const sponsor = bundle.sponsorships.find((sponsorship) => sponsorship.role === 'sponsor');
    expect(sponsor).toBeDefined();
    expect(sponsor?.chamber).toBe('senate'); // sponsor/cosponsor: the OTHER chamber
  });

  it('derives introducedOn and latestActionOn/Text from the earliest/latest real actions', () => {
    const record = toBillRecordFromApi(recordedBill('HB 1065'), '2026-09-27T23:17:00.000Z');
    const bundle = bundleOf(recordedBill('HB 1065'), SESSION_ID, { directory: REAL_DIRECTORY });
    const sorted = [...record.actions].sort((left, right) => left.order - right.order);
    const first = sorted[0];
    const last = sorted.at(-1);

    expect(bundle.bill.introducedOn).toBe(first?.date ?? null);
    expect(bundle.bill.latestActionOn).toBe(last?.date ?? null);
    expect(bundle.bill.latestActionText).toBe(last?.description ?? null);
  });

  it('extracts a version PDF link into text_url for a real version that has one', () => {
    const bundle = bundleOf(recordedBill('HB 1032'), SESSION_ID, { directory: REAL_DIRECTORY });
    const withPdf = bundle.versions.filter((version) => version.textUrl !== null);
    expect(withPdf.length).toBeGreaterThan(0);
    for (const version of withPdf) {
      expect(version.textUrl).toMatch(/\.pdf$/i);
    }
  });

  it("keeps the source payload (minus votes, which live in each vote's own raw) tagged with its adapter", () => {
    const bundle = bundleOf(recordedBill('SB 164'), SESSION_ID, { directory: REAL_DIRECTORY });
    const raw = bundle.bill.raw as OpenStatesRawEnvelope;
    expect(raw.adapter).toBe('openstates-api-v3');
    expect(raw.payload).not.toHaveProperty('votes');
    expect(raw.payload).toHaveProperty('id', recordedBill('SB 164').id);
  });

  it('re-run is a no-op at the mapping level even when upstream regenerates every sub-object UUID', () => {
    const original = recordedBill('HB 1065');
    const regenerated = withRegeneratedUuids(original);
    const first = bundleOf(original, SESSION_ID, { directory: REAL_DIRECTORY });
    const second = bundleOf(regenerated, SESSION_ID, { directory: REAL_DIRECTORY });

    expect(second.bill.sourceId).toBe(first.bill.sourceId);
    expect(second.sponsorships.map((row) => row.sourceKey).sort()).toEqual(
      first.sponsorships.map((row) => row.sourceKey).sort(),
    );
    expect(second.actions.map((row) => row.sourceKey).sort()).toEqual(
      first.actions.map((row) => row.sourceKey).sort(),
    );
    expect((second.votes ?? []).map((vote) => vote.vote.sourceId).sort()).toEqual(
      (first.votes ?? []).map((vote) => vote.vote.sourceId).sort(),
    );
  });
});

describe("mapBillRecord: version keying picks the LOWEST print number among a version's links", () => {
  it('keys a version by its lowest-numbered IGA print link, not link order', () => {
    const bill = baseBillDto({
      identifier: 'HB 9002',
      versions: [
        {
          id: 'v1',
          note: 'Committee amendment',
          date: '',
          links: [
            {
              url: 'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB9002/HB9002.08.COMH.pdf',
              media_type: 'application/pdf',
            },
            {
              url: 'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB9002/HB9002.02.COMH.pdf',
              media_type: 'application/pdf',
            },
          ],
        },
      ],
    });
    const result = mapBillRecord(toBillRecordFromApi(bill, '2026-01-01T00:00:00.000Z'), {
      sessionId: SESSION_ID,
      sessionIdentifier: '2026',
      directory: REAL_DIRECTORY,
      previous: { byVote: new Map() },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.versions[0]?.sourceKey).toBe('HB9002.02.COMH');
  });

  it('falls back to note+date and appends #2 on a second occurrence of the same fallback key', () => {
    const bill = baseBillDto({
      identifier: 'HB 9003',
      versions: [
        { id: 'v1', note: 'Introduced', date: '', links: [] },
        { id: 'v2', note: 'Introduced', date: '', links: [] },
      ],
    });
    const result = mapBillRecord(toBillRecordFromApi(bill, '2026-01-01T00:00:00.000Z'), {
      sessionId: SESSION_ID,
      sessionIdentifier: '2026',
      directory: REAL_DIRECTORY,
      previous: { byVote: new Map() },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const keys = result.value.versions.map((version) => version.sourceKey);
    expect(new Set(keys).size).toBe(2); // no collision despite the identical note/date
    expect(result.value.issues.some((issue) => issue.kind === 'version-key-fallback')).toBe(true);
  });
});

describe('mapBillRecord: failure paths are fatal for the bill only (AC3 / design §5.1)', () => {
  const context = {
    sessionId: SESSION_ID,
    sessionIdentifier: '2026',
    directory: REAL_DIRECTORY,
    previous: { byVote: new Map() },
  };

  it('rejects an unparseable bill identifier', () => {
    const bill = baseBillDto({ identifier: 'not a bill id' });
    const result = mapBillRecord(toBillRecordFromApi(bill, '2026-01-01T00:00:00.000Z'), context);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('bill-identifier');
    }
  });

  it('rejects an origin organization that is not a chamber', () => {
    const bill = baseBillDto({
      from_organization: { id: 'org-x', name: 'Executive', classification: 'executive' },
    });
    const result = mapBillRecord(toBillRecordFromApi(bill, '2026-01-01T00:00:00.000Z'), context);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('origin-chamber');
    }
  });

  it('rejects a bill whose actions repeat an order (design: the upstream sequence must be unique)', () => {
    const bill = baseBillDto({
      actions: [
        {
          id: 'a1',
          organization: { id: 'org-house', name: 'House', classification: 'lower' },
          description: 'First',
          date: '2026-01-01',
          classification: [],
          order: 1,
        },
        {
          id: 'a2',
          organization: { id: 'org-house', name: 'House', classification: 'lower' },
          description: 'Also first?',
          date: '2026-01-02',
          classification: [],
          order: 1,
        },
      ],
    });
    const result = mapBillRecord(toBillRecordFromApi(bill, '2026-01-01T00:00:00.000Z'), context);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('duplicate-action-order');
    }
  });

  it('rejects an action whose date is not YYYY-MM-DD', () => {
    const bill = baseBillDto({
      actions: [
        {
          id: 'a1',
          organization: { id: 'org-house', name: 'House', classification: 'lower' },
          description: 'First',
          date: 'not-a-date',
          classification: [],
          order: 1,
        },
      ],
    });
    const result = mapBillRecord(toBillRecordFromApi(bill, '2026-01-01T00:00:00.000Z'), context);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('action-date');
    }
  });

  it('flags an unknown sponsorship role as an issue but still includes the row with no chamber', () => {
    const bill = baseBillDto({
      sponsorships: [
        {
          id: 's1',
          name: 'Some Legislator',
          entity_type: 'person',
          primary: false,
          classification: 'petitioner',
          person: null,
        },
      ],
    });
    const result = mapBillRecord(toBillRecordFromApi(bill, '2026-01-01T00:00:00.000Z'), context);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.sponsorships[0]?.chamber).toBeNull();
    expect(result.value.issues.some((issue) => issue.kind === 'unknown-sponsorship-role')).toBe(
      true,
    );
  });

  it('leaves votes null on the bundle when the source record carries no vote set', () => {
    const record = {
      ...toBillRecordFromApi(baseBillDto(), '2026-01-01T00:00:00.000Z'),
      votes: null,
    };
    const result = mapBillRecord(record, context);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.votes).toBeNull();
    }
  });
});
