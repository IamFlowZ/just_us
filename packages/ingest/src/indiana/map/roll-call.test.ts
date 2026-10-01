import { describe, expect, it } from 'vitest';
import { buildVoteKey, motionKey, parseRollCallPdfUrl, voteStartKey } from './roll-call.js';

const HB1065_ROLL_CALL_231 =
  'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1065/rollcalls/HB1065.231_S.pdf';
const HB1065_BILL_ID = 'ocd-bill/ea6b8c9c-fd0b-4f51-87db-c6a8d56eed75';
const HB1065_SENATE_THIRD_READING = {
  sessionIdentifier: '2026',
  chamber: 'senate',
  billSourceId: HB1065_BILL_ID,
  startDate: '2026-02-24T11:35:46-05:00',
  motionText: 'HB 1065 - Niemeyer - 3rd Reading',
  sources: [{ url: HB1065_ROLL_CALL_231, note: '' }],
} as const;
const HASH_KEY_PATTERN = /^in:2026:house:h:[0-9a-f]{16}$/;

describe('parseRollCallPdfUrl', () => {
  it.each([
    [HB1065_ROLL_CALL_231, 231, 'senate'],
    [
      'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1032/rollcalls/HB1032.28_H.pdf',
      28,
      'house',
    ],
    [
      'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1032/rollcalls/HB1032.8_S.pdf',
      8,
      'senate',
    ],
    [
      'https://iga.in.gov/pdf-documents/124/2026/senate/bills/SB0164/rollcalls/SB0164.344_H.pdf',
      344,
      'house',
    ],
  ] as const)('%s → roll call %i in the %s', (url, number, chamber) => {
    expect(parseRollCallPdfUrl(url)).toEqual({ number, chamber, pdfUrl: url });
  });

  it.each([
    'https://iga.in.gov/legislative/2026/bills/house/1065',
    'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1065/HB1065.05.ENGS.pdf',
    'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1032/rollcalls/HB1032.99_H',
    'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1032/rollcalls/HB1032.28_X.pdf',
    'not a url',
  ])('returns null for %s', (url) => {
    expect(parseRollCallPdfUrl(url)).toBeNull();
  });
});

describe('buildVoteKey', () => {
  it('keys a vote by its per-chamber roll-call number (natural key, independent of upstream ids)', () => {
    expect(buildVoteKey(HB1065_SENATE_THIRD_READING)).toEqual({
      sourceId: 'in:2026:senate:rc:231',
      rollCall: { number: 231, chamber: 'senate', pdfUrl: HB1065_ROLL_CALL_231 },
      kind: 'roll-call',
    });
  });

  it('uses the first source that parses and agrees with the chamber', () => {
    const key = buildVoteKey({
      ...HB1065_SENATE_THIRD_READING,
      sources: [
        { url: 'https://iga.in.gov/legislative/2026/bills/house/1065', note: '' },
        { url: HB1065_ROLL_CALL_231, note: '' },
      ],
    });
    expect(key.sourceId).toBe('in:2026:senate:rc:231');
  });

  it("falls back to a content hash when the PDF's H/S letter contradicts the vote's chamber (synthetic)", () => {
    const key = buildVoteKey({ ...HB1065_SENATE_THIRD_READING, chamber: 'house' });
    expect(key.kind).toBe('content-hash');
    expect(key.rollCall).toBeNull();
    expect(key.sourceId).toMatch(HASH_KEY_PATTERN);
  });

  it('falls back to a content hash without a parseable source', () => {
    const key = buildVoteKey({ ...HB1065_SENATE_THIRD_READING, chamber: 'house', sources: [] });
    expect(key.sourceId).toMatch(HASH_KEY_PATTERN);
  });

  it('hash keys ignore motion-text case and whitespace', () => {
    const base = buildVoteKey({ ...HB1065_SENATE_THIRD_READING, chamber: 'house', sources: [] });
    const reformatted = buildVoteKey({
      ...HB1065_SENATE_THIRD_READING,
      chamber: 'house',
      sources: [],
      motionText: '  hb 1065  -  NIEMEYER - 3rd   reading ',
    });
    expect(reformatted.sourceId).toBe(base.sourceId);
  });

  it('hash keys follow the start instant, not how its offset is written', () => {
    const base = buildVoteKey({ ...HB1065_SENATE_THIRD_READING, chamber: 'house', sources: [] });
    const sameInstantInUtc = buildVoteKey({
      ...HB1065_SENATE_THIRD_READING,
      chamber: 'house',
      sources: [],
      startDate: '2026-02-24T16:35:46+00:00',
    });
    const oneSecondLater = buildVoteKey({
      ...HB1065_SENATE_THIRD_READING,
      chamber: 'house',
      sources: [],
      startDate: '2026-02-24T11:35:47-05:00',
    });
    expect(sameInstantInUtc.sourceId).toBe(base.sourceId);
    expect(oneSecondLater.sourceId).not.toBe(base.sourceId);
  });

  it('hash keys differ between bills', () => {
    const base = buildVoteKey({ ...HB1065_SENATE_THIRD_READING, chamber: 'house', sources: [] });
    const otherBill = buildVoteKey({
      ...HB1065_SENATE_THIRD_READING,
      chamber: 'house',
      sources: [],
      billSourceId: 'ocd-bill/9cf1f4e2-3858-43bf-9d41-b1948e06eb99',
    });
    expect(otherBill.sourceId).not.toBe(base.sourceId);
  });
});

describe('voteStartKey and motionKey', () => {
  it('normalise a start date to its UTC instant, or keep a bare date', () => {
    expect(voteStartKey('2026-02-24T11:35:46-05:00')).toBe('2026-02-24T16:35:46.000Z');
    expect(voteStartKey('2026-02-24')).toBe('2026-02-24');
  });

  it('lower-case and collapse motion text', () => {
    expect(motionKey('  HB 1065 -  Niemeyer - 3rd Reading ')).toBe(
      'hb 1065 - niemeyer - 3rd reading',
    );
  });
});
