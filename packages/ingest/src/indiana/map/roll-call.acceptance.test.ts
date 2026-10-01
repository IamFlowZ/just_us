/**
 * Acceptance tests for AC3's vote natural key ("vote events deduplicated by a natural key documented
 * in the design") derived from docs/design/M1-06-open-states.md §3.8: `in:{session}:{chamber}:rc:{n}`
 * from the roll-call PDF URL, with a sha256 content-hash fallback when no source parses or the parsed
 * chamber disagrees with the vote's own chamber.
 */
import { describe, expect, it } from 'vitest';
import { toBillRecordFromApi } from '../records/api-bill-record.js';
import type { OpenStatesLinkRecord } from '../records/bill-record.js';
import { recordedBill } from '../test-support/recorded-fixtures.js';
import { buildVoteKey, motionKey, parseRollCallPdfUrl, voteStartKey } from './roll-call.js';

function realVote(identifier: 'HB 1065' | 'HB 1032' | 'SB 164', chamber: 'house' | 'senate') {
  const record = toBillRecordFromApi(recordedBill(identifier), '2026-09-27T23:17:00.000Z');
  const vote = record.votes?.find(
    (candidate) =>
      candidate.organizationClassification === (chamber === 'house' ? 'lower' : 'upper'),
  );
  if (vote === undefined) {
    throw new Error(`No recorded ${chamber} vote for ${identifier}`);
  }
  return { record, vote };
}

describe('parseRollCallPdfUrl on real IGA roll-call PDF names', () => {
  it('parses the real HB 1065 Senate roll call (231)', () => {
    const { vote } = realVote('HB 1065', 'senate');
    const source = vote.sources[0];
    expect(source).toBeDefined();
    const parsed = parseRollCallPdfUrl(source?.url ?? '');
    expect(parsed).toEqual({ number: 231, chamber: 'senate', pdfUrl: source?.url });
  });

  it('parses the real HB 1065 House roll call (168)', () => {
    const { vote } = realVote('HB 1065', 'house');
    const parsed = parseRollCallPdfUrl(vote.sources[0]?.url ?? '');
    expect(parsed?.number).toBe(168);
    expect(parsed?.chamber).toBe('house');
  });

  it('parses the real SB 164 Senate (137) and House (344) roll calls', () => {
    const senate = realVote('SB 164', 'senate');
    const house = realVote('SB 164', 'house');
    expect(parseRollCallPdfUrl(senate.vote.sources[0]?.url ?? '')?.number).toBe(137);
    expect(parseRollCallPdfUrl(house.vote.sources[0]?.url ?? '')?.number).toBe(344);
  });

  it('parses the real HB 1032 Senate (8, defeated) and both House roll calls (28 and 10)', () => {
    const record = toBillRecordFromApi(recordedBill('HB 1032'), '2026-09-27T23:17:00.000Z');
    const senateVote = record.votes?.find((v) => v.organizationClassification === 'upper');
    const houseVotes = record.votes?.filter((v) => v.organizationClassification === 'lower') ?? [];
    expect(parseRollCallPdfUrl(senateVote?.sources[0]?.url ?? '')?.number).toBe(8);
    const houseNumbers = houseVotes
      .map((vote) => parseRollCallPdfUrl(vote.sources[0]?.url ?? '')?.number)
      .sort((a, b) => (a ?? 0) - (b ?? 0));
    expect(houseNumbers).toEqual([10, 28]);
  });

  it('returns null for a URL that does not carry the {TYPE}{N}.{roll}_{H|S}.pdf shape', () => {
    expect(parseRollCallPdfUrl('https://iga.in.gov/legislative/2026/bills/house/1065')).toBeNull();
    expect(parseRollCallPdfUrl('not a url')).toBeNull();
  });
});

describe('buildVoteKey: roll-call form vs. content-hash fallback (AC3)', () => {
  it('builds the documented roll-call key for a real vote whose source parses and matches its chamber', () => {
    const { record, vote } = realVote('HB 1065', 'senate');
    const key = buildVoteKey({
      sessionIdentifier: record.sessionIdentifier,
      chamber: 'senate',
      billSourceId: record.openstatesBillId,
      startDate: vote.startDate,
      motionText: vote.motionText,
      sources: vote.sources,
    });
    expect(key).toEqual({
      sourceId: 'in:2026:senate:rc:231',
      rollCall: { number: 231, chamber: 'senate', pdfUrl: vote.sources[0]?.url },
      kind: 'roll-call',
    });
  });

  it('falls back to a content hash when no source parses as a roll-call PDF', () => {
    const key = buildVoteKey({
      sessionIdentifier: '2026',
      chamber: 'senate',
      billSourceId: 'ocd-bill/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      startDate: '2026-02-24T11:35:46-05:00',
      motionText: 'HB 1065 - Niemeyer - 3rd Reading',
      sources: [
        { url: 'https://iga.in.gov/legislative/2026/bills/house/1065', note: 'IGA bill page' },
      ],
    });
    expect(key.kind).toBe('content-hash');
    expect(key.rollCall).toBeNull();
    expect(key.sourceId).toMatch(/^in:2026:senate:h:[0-9a-f]{16}$/);
  });

  it('falls back to a content hash when a roll-call URL exists but for the OTHER chamber', () => {
    const houseUrl =
      'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1032/rollcalls/HB1032.28_H.pdf';
    const key = buildVoteKey({
      sessionIdentifier: '2026',
      chamber: 'senate',
      billSourceId: 'ocd-bill/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      startDate: '2025-12-05T13:26:06-05:00',
      motionText: 'HB 1032 - Smaltz - 3rd Reading',
      sources: [{ url: houseUrl, note: '' }],
    });
    expect(key.kind).toBe('content-hash');
  });

  it('falls back to a content hash with no sources at all', () => {
    const key = buildVoteKey({
      sessionIdentifier: '2026',
      chamber: 'house',
      billSourceId: 'ocd-bill/cccccccc-cccc-cccc-cccc-cccccccccccc',
      startDate: '2026-01-01T00:00:00Z',
      motionText: 'anything',
      sources: [],
    });
    expect(key.kind).toBe('content-hash');
    expect(key.rollCall).toBeNull();
  });

  it('the hash is deterministic (same input twice) and changes when the motion text changes', () => {
    const base = {
      sessionIdentifier: '2026',
      chamber: 'house' as const,
      billSourceId: 'ocd-bill/dddddddd-dddd-dddd-dddd-dddddddddddd',
      startDate: '2026-01-01T00:00:00Z',
      sources: [],
    };
    const first = buildVoteKey({ ...base, motionText: 'HB 1001 - Mishler' });
    const second = buildVoteKey({ ...base, motionText: 'HB 1001 - Mishler' });
    const changed = buildVoteKey({ ...base, motionText: 'HB 1001 - Mishler - corrected' });
    expect(first.sourceId).toBe(second.sourceId);
    expect(first.sourceId).not.toBe(changed.sourceId);
  });

  it('the hash is insensitive to whitespace/case differences in the motion text via motionKey', () => {
    expect(motionKey('  HB 1001   -   Mishler  ')).toBe(motionKey('hb 1001 - mishler'));
  });

  it('voteStartKey reads the bare date when there is no parseable instant', () => {
    expect(voteStartKey('2026-02-24')).toBe('2026-02-24');
  });

  it('the roll-call key format matches the documented in:{session}:{chamber}:rc:{n} shape exactly', () => {
    const links: readonly OpenStatesLinkRecord[] = [
      {
        url: 'https://iga.in.gov/pdf-documents/124/2026/senate/bills/SB0164/rollcalls/SB0164.137_S.pdf',
        note: '',
      },
    ];
    const key = buildVoteKey({
      sessionIdentifier: '2026',
      chamber: 'senate',
      billSourceId: 'ocd-bill/eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',
      startDate: '2026-01-29T11:05:33-05:00',
      motionText: 'SB 164 - Spencer - 3rd Reading',
      sources: links,
    });
    expect(key.sourceId).toBe('in:2026:senate:rc:137');
  });
});
