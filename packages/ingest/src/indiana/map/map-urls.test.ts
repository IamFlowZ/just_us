/**
 * M2-18 U2 for the Indiana mappers: every stored URL a source supplies goes through parseHttpUrl.
 * Each case substitutes `javascript:alert(1)` into a recorded record in the test (never a
 * fabricated file) and checks the field is nulled, the link dropped or the next candidate used,
 * with one 'rejected-url' issue naming the field, and the rest of the row unchanged.
 */
import { describe, expect, it } from 'vitest';
import { toBillRecordFromApi } from '../records/api-bill-record.js';
import type { OpenStatesBillRecord } from '../records/bill-record.js';
import { NO_PREVIOUS_RESOLUTIONS } from '../resolve/resolve-vote-positions.js';
import {
  RECORDED_AT,
  recordedBill,
  recordedCurrentPeople,
  recordedDirectory,
} from '../test-support/recorded-fixtures.js';
import { type BillBundle, mapBillRecord } from './map-bill.js';
import { mapPerson } from './map-person.js';
import type { MappingIssue } from './mapping-issues.js';

const BAD = 'javascript:alert(1)';
const CONTEXT = {
  sessionId: '11111111-1111-4111-8111-111111111111',
  sessionIdentifier: '2026',
  directory: recordedDirectory(),
  previous: NO_PREVIOUS_RESOLUTIONS,
} as const;

function bundleOf(record: OpenStatesBillRecord): BillBundle {
  const mapped = mapBillRecord(record, CONTEXT);
  if (!mapped.ok) {
    throw new Error(`${mapped.error.kind}: ${mapped.error.message}`);
  }
  return mapped.value;
}

function rejectedIssues(issues: readonly MappingIssue[]): readonly MappingIssue[] {
  return issues.filter((issue) => issue.kind === 'rejected-url');
}

const hb1065 = toBillRecordFromApi(recordedBill('HB 1065'), RECORDED_AT);
const clean = bundleOf(hb1065);

describe('Indiana bill URLs (M2-18 U2, recorded HB 1065)', () => {
  it('the unmodified recorded bill has no rejected URL', () => {
    expect(rejectedIssues(clean.issues)).toEqual([]);
    expect(clean.bill.sourceUrl).toMatch(/^https:\/\/iga\.in\.gov\//);
  });

  it('a bad version link is dropped, text_url comes from the remaining links, the rest is unchanged', () => {
    // Indiana prints carry one PDF link each, so dropping it leaves no link and no text_url.
    const [first, ...rest] = hb1065.versions;
    if (first === undefined || first.links.length === 0) {
      throw new Error('fixture invariant: HB 1065 has a version with a link');
    }
    const pdf = first.links.find((link) => link.mediaType === 'application/pdf');
    const record = {
      ...hb1065,
      versions: [
        {
          ...first,
          links: first.links.map((link) => (link === pdf ? { ...link, url: BAD } : link)),
        },
        ...rest,
      ],
    };
    const bundle = bundleOf(record);
    const cleanVersion = clean.versions.find((version) => version.name === first.note);
    const version = bundle.versions.find((candidate) => candidate.name === first.note);
    expect(version?.links).toHaveLength(first.links.length - 1);
    expect(JSON.stringify(version?.links)).not.toContain('javascript');
    expect(version?.textUrl).toBeNull();
    // The print number lives in the replaced URL, so this version's key falls back; nothing else moves.
    const withoutLinkFields = { links: undefined, textUrl: undefined, sourceKey: undefined };
    expect({ ...version, ...withoutLinkFields }).toEqual({ ...cleanVersion, ...withoutLinkFields });
    expect(rejectedIssues(bundle.issues)).toEqual([
      { kind: 'rejected-url', detail: 'bill_version.links.url scheme javascript://-' },
    ]);
    expect(bundle.bill).toEqual(clean.bill);
  });

  it('a bad IGA page falls back to the Open States URL; both bad leaves source_url null', () => {
    const badIga = {
      ...hb1065,
      sources: hb1065.sources.map((source) =>
        source.url.startsWith('https://iga.in.gov/legislative/')
          ? { ...source, url: `https://iga.in.gov/legislative/${BAD}https://x.org` }
          : source,
      ),
    };
    const fallback = bundleOf(badIga);
    expect(fallback.bill.sourceUrl).toBe(hb1065.openstatesUrl);
    expect(rejectedIssues(fallback.issues)).toEqual([
      { kind: 'rejected-url', detail: 'bill.source_url glued-urls https://iga.in.gov' },
    ]);
    expect({ ...fallback.bill, sourceUrl: null }).toEqual({ ...clean.bill, sourceUrl: null });

    const bothBad = bundleOf({ ...badIga, openstatesUrl: BAD });
    expect(bothBad.bill.sourceUrl).toBeNull();
    expect(rejectedIssues(bothBad.issues)).toHaveLength(2);
  });

  it('a bad vote source leaves votes.source_url null with an issue', () => {
    const votes = hb1065.votes ?? [];
    const [vote, ...others] = votes;
    if (vote === undefined) {
      throw new Error('fixture invariant: HB 1065 has a vote');
    }
    const bundle = bundleOf({
      ...hb1065,
      votes: [
        { ...vote, sources: vote.sources.map((source) => ({ ...source, url: BAD })) },
        ...others,
      ],
    });
    const nulled = bundle.votes?.filter((entry) => entry.vote.sourceUrl === null) ?? [];
    expect(nulled).toHaveLength(1);
    expect(rejectedIssues(bundle.issues)).toEqual(
      vote.sources.length === 0
        ? []
        : [{ kind: 'rejected-url', detail: 'vote.source_url scheme javascript://-' }],
    );
  });
});

describe('Indiana person URLs (M2-18 U2, recorded Beau Baird)', () => {
  const baird = recordedCurrentPeople().find((person) => person.name === 'Beau Baird');
  if (baird === undefined) {
    throw new Error('fixture lost Beau Baird');
  }
  const draftOf = (person: typeof baird) => {
    const mapped = mapPerson(person, 'current');
    if (mapped.kind !== 'legislator') {
      throw new Error('skipped');
    }
    return mapped.draft;
  };
  const cleanDraft = draftOf(baird);

  it('the unmodified recorded person has no rejected URL', () => {
    expect(rejectedIssues(cleanDraft.issues)).toEqual([]);
  });

  it.each([
    ['image', 'imageUrl', 'legislator.image_url'],
    ['openstates_url', 'sourceUrl', 'legislator.source_url'],
  ] as const)('a bad %s nulls %s with one issue', (dtoField, rowField, urlField) => {
    const draft = draftOf({ ...baird, [dtoField]: BAD });
    expect(draft.row[rowField]).toBeNull();
    expect(rejectedIssues(draft.issues)).toEqual([
      { kind: 'rejected-url', detail: `${urlField} scheme javascript://-` },
    ]);
    expect({ ...draft.row, [rowField]: null }).toEqual({
      ...cleanDraft.row,
      [rowField]: null,
      raw: draft.row.raw,
    });
  });

  it('a bad IGA page link falls to the next link and is reported', () => {
    const links = baird.links.map((link) =>
      link.url === cleanDraft.row.websiteUrl ? { ...link, url: `${link.url}https://x.org` } : link,
    );
    const draft = draftOf({ ...baird, links });
    expect(draft.row.websiteUrl).not.toBe(cleanDraft.row.websiteUrl);
    expect(rejectedIssues(draft.issues)).toEqual([
      { kind: 'rejected-url', detail: 'legislator.website_url glued-urls https://iga.in.gov' },
    ]);
  });
});
