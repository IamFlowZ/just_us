import { sha256Hex } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { toBillRecordFromApi } from '../records/api-bill-record.js';
import type { OpenStatesAbstractRecord, OpenStatesBillRecord } from '../records/bill-record.js';
import {
  RECORDED_AT,
  type RECORDED_DIGEST_EDGE_IDENTIFIERS,
  recordedDigestEdgeBill,
} from '../test-support/recorded-fixtures.js';
import {
  DIGEST_HASH_PREFIX,
  DIGEST_WHITESPACE_CLASS,
  type IndianaDigestDraft,
  mapDigest,
  normalizeDigestText,
} from './map-digest.js';

function edgeRecord(
  identifier: (typeof RECORDED_DIGEST_EDGE_IDENTIFIERS)[number],
): OpenStatesBillRecord {
  return toBillRecordFromApi(recordedDigestEdgeBill(identifier), RECORDED_AT);
}

/** The recorded record's abstracts (never null from the API adapter). */
function abstractsOf(record: OpenStatesBillRecord): readonly OpenStatesAbstractRecord[] {
  if (record.abstracts === null) {
    throw new Error(`${record.identifier}: the API adapter always provides abstracts`);
  }
  return record.abstracts;
}

function digestOf(draft: IndianaDigestDraft): Extract<IndianaDigestDraft, { kind: 'digest' }> {
  if (draft.kind !== 'digest') {
    throw new Error(`expected a digest, got ${draft.kind}`);
  }
  return draft;
}

const hb1001 = edgeRecord('HB 1001');
const hb1273 = edgeRecord('HB 1273');
const sb40 = edgeRecord('SB 40');
const hr1 = edgeRecord('HR 1');
const hr15 = edgeRecord('HR 15');
const hcr16 = edgeRecord('HCR 16');
const [hb1001Digest] = abstractsOf(hb1001);
const [sb40None] = abstractsOf(sb40);
if (hb1001Digest === undefined || sb40None === undefined) {
  throw new Error('the digest edge fixture lost its abstracts');
}

describe('normalizeDigestText', () => {
  it('collapses line wraps, double spaces and tabs to one space and trims', () => {
    expect(normalizeDigestText('  one\ntwo  three\tfour\r\n five  ')).toBe(
      'one two three four five',
    );
  });

  it('turns the recorded mid-sentence line wrap of HB 1273 into a space', () => {
    const [raw] = abstractsOf(hb1273);
    expect(raw?.abstract).toContain('would\nhave');
    const normalised = normalizeDigestText(raw?.abstract ?? '');
    expect(normalised).toContain('would have on entity interest holders');
    expect(normalised).not.toMatch(/\s{2}|\n/);
  });

  it('leaves every other character untouched: curly quotes, dashes, section signs', () => {
    const text = 'Defines “qualified entity” – see IC 6-1.1 § 3 — and ‘other’ terms.';
    expect(normalizeDigestText(text)).toBe(text);
  });
});

describe('DIGEST_WHITESPACE_CLASS', () => {
  it('matches exactly the code points ECMAScript \\s matches (the set QA SQL must collapse too)', () => {
    const ours = new RegExp(`^${DIGEST_WHITESPACE_CLASS}$`, 'u');
    const disagreements: string[] = [];
    for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1) {
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
        continue;
      }
      const character = String.fromCodePoint(codePoint);
      if (ours.test(character) !== /^\s$/u.test(character)) {
        disagreements.push(codePoint.toString(16));
      }
    }
    expect(disagreements).toEqual([]);
  });

  it('treats "None" followed by a non-breaking space as the None literal', () => {
    expect(mapDigest([{ abstract: 'None\u00a0', note: 'Digest' }], 'Vehicle Bill.').digest).toEqual(
      {
        kind: 'absent',
        reason: 'none-literal',
      },
    );
  });
});

describe('mapDigest: what counts as a digest (design §4.1)', () => {
  it('maps a real digest (HB 1001: 2,919 characters, untruncated)', () => {
    const { digest, issues } = mapDigest(abstractsOf(hb1001), hb1001.title);
    const mapped = digestOf(digest);
    expect(issues).toEqual([]);
    expect(mapped.headline).toBe('Housing matters.');
    expect(mapped.bodyMarkdown).toBe(hb1001Digest.abstract);
    expect(mapped.bodyMarkdown).toHaveLength(2_919);
    expect(mapped.structured).toEqual({ source: 'openstates', note: 'Digest' });
    expect(mapped.inputSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('treats the literal "None" as no digest (SB 40, a vehicle bill)', () => {
    expect(sb40.title).toBe('Vehicle Bill.');
    expect(mapDigest(abstractsOf(sb40), sb40.title)).toEqual({
      digest: { kind: 'absent', reason: 'none-literal' },
      issues: [],
    });
  });

  it('treats a bill without abstracts as no digest (HR 15)', () => {
    expect(abstractsOf(hr15)).toEqual([]);
    expect(mapDigest(abstractsOf(hr15), hr15.title).digest).toEqual({
      kind: 'absent',
      reason: 'no-abstract',
    });
  });

  it.each(['', '   ', '\n'])('treats a blank digest %j as no digest', (blank) => {
    expect(mapDigest([{ abstract: blank, note: 'Digest' }], 'Title.').digest).toEqual({
      kind: 'absent',
      reason: 'blank',
    });
  });

  it('prefers none-literal over blank when both appear', () => {
    expect(
      mapDigest(
        [
          { abstract: ' ', note: 'Digest' },
          { abstract: 'None', note: 'Digest' },
        ],
        'Title.',
      ).digest,
    ).toEqual({ kind: 'absent', reason: 'none-literal' });
  });

  it('treats null abstracts as not provided (a bulk archive without bill_abstracts.csv)', () => {
    expect(mapDigest(null, 'Title.')).toEqual({ digest: { kind: 'not-provided' }, issues: [] });
  });

  it('keeps one digest when the same text appears twice (after normalisation)', () => {
    const wrapped = { ...hb1001Digest, abstract: hb1001Digest.abstract.replace('. ', '.\n') };
    const { digest, issues } = mapDigest([hb1001Digest, wrapped], hb1001.title);
    expect(issues).toEqual([]);
    expect(digestOf(digest).bodyMarkdown).toBe(hb1001Digest.abstract);
  });

  it('refuses to choose between two different digests: not provided, digest-ambiguous', () => {
    const [hb1273Digest] = abstractsOf(hb1273);
    if (hb1273Digest === undefined) {
      throw new Error('fixture lost HB 1273 abstract');
    }
    expect(mapDigest([hb1001Digest, hb1273Digest], hb1001.title)).toEqual({
      digest: { kind: 'not-provided' },
      issues: [{ kind: 'digest-ambiguous', detail: '2 different digests' }],
    });
  });

  it('ignores an abstract whose note is not Digest, with an issue that names only the note', () => {
    const { digest, issues } = mapDigest(
      [{ abstract: hb1001Digest.abstract, note: 'Synopsis' }],
      hb1001.title,
    );
    expect(digest).toEqual({ kind: 'absent', reason: 'no-abstract' });
    expect(issues).toEqual([{ kind: 'abstract-not-digest', detail: 'note "Synopsis"' }]);
  });

  it('matches the Digest note case-insensitively and after trimming', () => {
    const { digest, issues } = mapDigest(
      [{ abstract: hb1001Digest.abstract, note: ' digest ' }],
      hb1001.title,
    );
    expect(issues).toEqual([]);
    expect(digest.kind).toBe('digest');
  });

  it('keeps a real digest that merely begins with "None"', () => {
    const text = 'None of the provisions of this act apply to a county.';
    expect(
      digestOf(mapDigest([{ abstract: text, note: 'Digest' }], 'Title.').digest),
    ).toMatchObject({ bodyMarkdown: text });
  });

  it('keeps a resolution digest even when it equals the title (HR 1)', () => {
    const mapped = digestOf(mapDigest(abstractsOf(hr1), hr1.title).digest);
    expect(mapped.headline).toBe('Honoring John Kautzman.');
    expect(mapped.bodyMarkdown).toBe('Honoring John Kautzman.');
  });

  it('unwraps a wrapped resolution digest (HCR 16)', () => {
    expect(digestOf(mapDigest(abstractsOf(hcr16), hcr16.title).digest).bodyMarkdown).toBe(
      'A CONCURRENT RESOLUTION recognizing and honoring volunteer firefighters with 50 years or more of services.',
    );
  });
});

describe('mapDigest: headline, body and hash', () => {
  it('uses the trimmed title as the headline', () => {
    expect(digestOf(mapDigest(abstractsOf(hb1001), '  Housing matters. ').digest).headline).toBe(
      'Housing matters.',
    );
  });

  it("falls back to the digest's first sentence when the title is empty", () => {
    const mapped = digestOf(mapDigest(abstractsOf(hb1273), '   ').digest);
    expect(mapped.headline).toBe(
      'Provides that if a proxy advisor makes a recommendation against entity management on an entity proposal or proxy proposal, or makes a default recommendation or policy concerning votes against entity management on entity proposals or proxy proposals, and the proxy advisor does not do so based on a written financial analysis, the proxy advisor shall do the following: (1) At the time the proxy advisor provides the proxy advisory services, provide a clear and conspicuous disclosure to each interest holder or any person acting on behalf of an interest holder, receiving the proxy advisory services, that: (A) identifies the services being provided by the proxy advisor; (B) identifies the recommendation at issue; and (C) states that the proxy advisor has made the recommendation without utilizing a written financial analysis regarding the impact that the recommended action would have on entity interest holders.',
    );
  });

  it('uses the whole digest as the headline when it has no sentence boundary and no title', () => {
    expect(
      digestOf(mapDigest([{ abstract: 'Honoring John Kautzman.', note: 'Digest' }], '').digest)
        .headline,
    ).toBe('Honoring John Kautzman.');
  });

  it('escapes Markdown and HTML specials in the body', () => {
    const mapped = digestOf(
      mapDigest([{ abstract: 'a * b _ c [d] `e` \\ <f> & g', note: 'Digest' }], 'T.').digest,
    );
    expect(mapped.bodyMarkdown).toBe('a \\* b \\_ c \\[d\\] \\`e\\` \\\\ &lt;f&gt; &amp; g');
  });

  it('hashes the prefix, the headline and the normalised text', () => {
    const mapped = digestOf(mapDigest(abstractsOf(hcr16), hcr16.title).digest);
    const normalised = normalizeDigestText(abstractsOf(hcr16)[0]?.abstract ?? '');
    expect(mapped.inputSha256).toBe(
      sha256Hex(
        new TextEncoder().encode(`${DIGEST_HASH_PREFIX}\n${hcr16.title.trim()}\n${normalised}`),
      ),
    );
    expect(DIGEST_HASH_PREFIX).toBe('lsa-digest/v1');
  });

  it('is stable across calls and across line wraps, and changes with the text or the headline', () => {
    const base = digestOf(mapDigest(abstractsOf(hb1001), hb1001.title).digest).inputSha256;
    expect(digestOf(mapDigest(abstractsOf(hb1001), hb1001.title).digest).inputSha256).toBe(base);
    const rewrapped = [
      { ...hb1001Digest, abstract: `${hb1001Digest.abstract.replace(' ', '\n')} ` },
    ];
    expect(digestOf(mapDigest(rewrapped, hb1001.title).digest).inputSha256).toBe(base);
    const changed = [{ ...hb1001Digest, abstract: `${hb1001Digest.abstract} Amended.` }];
    expect(digestOf(mapDigest(changed, hb1001.title).digest).inputSha256).not.toBe(base);
    expect(digestOf(mapDigest(abstractsOf(hb1001), 'Housing.').digest).inputSha256).not.toBe(base);
  });
});
