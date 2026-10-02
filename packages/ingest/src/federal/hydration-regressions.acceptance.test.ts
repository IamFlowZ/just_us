/**
 * M1-08 §7.1 (tester): the three real-data hydration defects the backfill surfaced stay fixed, and
 * their neighbours do not break. GPO package ids carry version codes with digits ('eas2', 'rfs2',
 * 'eh1s'), and a Library of Congress action can come without text (S. 3359). Adversarial inputs are
 * built in code from the documented formats; the recorded `/text` fixtures are replayed as-is.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SourceDataError } from '../common/errors.js';
import type { BillKey } from './bill-types.js';
import { billActionItemSchema } from './congress-gov/schemas/bills.js';
import { govInfoTextUrl, packageOfVersion, parseGpoPackage, versionSourceKey } from './govinfo.js';
import { actionSourceKeys } from './mappers/bill-detail-mapper.js';
import { CONGRESS_GOV_FIXTURES_DIRECTORY } from './testing/federal-fixtures.js';

const HR6644: BillKey = { congress: 119, type: 'hr', number: 6644 };
const HR3426: BillKey = { congress: 119, type: 'hr', number: 3426 };

function urlFor(bill: string, code: string, extension = 'htm'): string {
  const match = /^(\d+)(?:-)?([a-z]+)(\d+)$/.exec(bill);
  const slug = match === null ? bill : `${match[2]}${match[3]}`;
  return `https://www.congress.gov/119/bills/${slug}/BILLS-119${slug}${code}.${extension}`;
}

describe('GPO version codes (the BILLS package id)', () => {
  it.each([
    // Seen live in the backfill (digits after letters, digits inside).
    ['eas2', HR6644, 'hr6644'],
    ['rfs2', HR3426, 'hr3426'],
    ['eh1s', HR3426, 'hr3426'],
    // The ordinary codes, and the adversarial neighbours named in the review brief.
    ['ih', HR6644, 'hr6644'],
    ['rh', HR6644, 'hr6644'],
    ['rh2', HR6644, 'hr6644'],
    ['enr', HR6644, 'hr6644'],
    ['eah', HR6644, 'hr6644'],
    ['eas', HR6644, 'hr6644'],
    ['pcs', HR6644, 'hr6644'],
    ['rhuc', HR3426, 'hr3426'],
    ['e1h2', HR3426, 'hr3426'],
  ])('reads %s from the package of %j', (code, expected, slug) => {
    for (const extension of ['htm', 'pdf', 'xml']) {
      expect(parseGpoPackage(urlFor(slug, code, extension), expected)).toEqual({
        packageId: `BILLS-119${slug}${code}`,
        collection: 'BILLS',
        versionCode: code,
      });
    }
    expect(
      parseGpoPackage(urlFor(slug, code, 'xml').replace(/\.xml$/, '_uslm.xml'), expected)
        ?.versionCode,
    ).toBe(code);
  });

  it.each([
    ['s', 'is', 5101, 's'],
    ['sjres', 'is', 12, 'sjres'],
    ['hconres', 'eh', 107, 'hconres'],
    ['sconres', 'ats', 6, 'sconres'],
    ['hres', 'ih', 1378, 'hres'],
    ['sres', 'rs', 940, 'sres'],
  ] as const)('keeps the type and the number apart: %s %s%i', (type, code, number, slugType) => {
    const expected: BillKey = { congress: 119, type, number };
    const url = `https://www.congress.gov/119/bills/${slugType}${number}/BILLS-119${slugType}${number}${code}.htm`;
    expect(parseGpoPackage(url, expected)?.versionCode).toBe(code);
  });

  it('ends the bill number at the first letter, so a code starting later never steals digits', () => {
    // H.R. 1 with code 'eh1s' must not read as H.R. 11 with code 'eh...'.
    const hr1: BillKey = { congress: 119, type: 'hr', number: 1 };
    expect(parseGpoPackage(urlFor('hr1', 'eh1s'), hr1)?.versionCode).toBe('eh1s');
    const hr11: BillKey = { congress: 119, type: 'hr', number: 11 };
    expect(() => parseGpoPackage(urlFor('hr1', 'eh1s'), hr11)).toThrow(SourceDataError);
  });

  it.each([
    ['another bill number', 'https://www.congress.gov/119/bills/hr6645/BILLS-119hr6645ih.htm'],
    ['another congress', 'https://www.congress.gov/118/bills/hr6644/BILLS-118hr6644ih.htm'],
    ['another type', 'https://www.congress.gov/119/bills/s6644/BILLS-119s6644is.htm'],
    ['a code-less package', 'https://www.congress.gov/119/bills/hr6644/BILLS-119hr6644.htm'],
    ['an upper-case code', 'https://www.congress.gov/119/bills/hr6644/BILLS-119hr6644IH.htm'],
    [
      'a code that starts with a digit',
      'https://www.congress.gov/119/bills/hr6644/BILLS-119hr66442.htm',
    ],
  ])('refuses a BILLS package naming %s (a source defect, not a guess)', (_label, url) => {
    expect(() => parseGpoPackage(url, HR6644)).toThrow(SourceDataError);
  });

  it('ignores files that are not packages and passes other collections through', () => {
    expect(parseGpoPackage('https://www.congress.gov/119/bills/hr6644/readme.txt', HR6644)).toBe(
      undefined,
    );
    expect(parseGpoPackage('not a url at all', HR6644)).toBe(undefined);
    expect(
      parseGpoPackage(
        'https://www.govinfo.gov/content/pkg/PLAW-119publ21/html/PLAW-119publ21.htm',
        HR6644,
      ),
    ).toEqual({ packageId: 'PLAW-119publ21', collection: 'PLAW', versionCode: null });
  });

  it('uses the code as the version key and falls back to the package id, then the type', () => {
    expect(
      versionSourceKey(
        {
          type: 'Engrossed Amendment Senate',
          formats: [{ type: 'PDF', url: urlFor('hr6644', 'eas2', 'pdf') }],
        },
        HR6644,
      ),
    ).toBe('eas2');
    expect(
      versionSourceKey(
        {
          type: 'Public Law',
          formats: [
            {
              type: 'PDF',
              url: 'https://www.govinfo.gov/content/pkg/PLAW-119publ21/pdf/PLAW-119publ21.pdf',
            },
          ],
        },
        HR6644,
      ),
    ).toBe('PLAW-119publ21');
    expect(versionSourceKey({ type: 'Referred in Senate!', formats: [] }, HR6644)).toBe(
      'type:referred-in-senate',
    );
  });

  it('prefers a format that names a BILLS code when others name only a collection', () => {
    const version = {
      type: 'x',
      formats: [
        {
          type: 'a',
          url: 'https://www.govinfo.gov/content/pkg/PLAW-119publ21/pdf/PLAW-119publ21.pdf',
        },
        { type: 'b', url: urlFor('hr6644', 'eh1s') },
      ],
    };
    expect(packageOfVersion(version, HR6644)?.versionCode).toBe('eh1s');
    expect(govInfoTextUrl('BILLS-119hr6644eh1s')).toBe(
      'https://api.govinfo.gov/packages/BILLS-119hr6644eh1s/htm',
    );
  });
});

describe('every recorded /text exchange still maps to a clean version key', () => {
  const textFixtures = readdirSync(CONGRESS_GOV_FIXTURES_DIRECTORY).filter((file) =>
    /^api-congress-gov-v3-bill-\d+-[a-z]+-\d+-text\./.test(file),
  );

  it('finds the recorded exchanges (the test would otherwise prove nothing)', () => {
    expect(textFixtures.length).toBeGreaterThanOrEqual(10);
  });

  it.each(textFixtures)('%s', (file) => {
    const match = /bill-(\d+)-([a-z]+)-(\d+)-text/.exec(file);
    if (match === null) {
      throw new Error(`unexpected fixture name ${file}`);
    }
    const key = { congress: Number(match[1]), type: match[2], number: Number(match[3]) } as BillKey;
    const exchange: unknown = JSON.parse(
      readFileSync(join(CONGRESS_GOV_FIXTURES_DIRECTORY, file), 'utf8'),
    );
    const body: unknown =
      typeof exchange === 'object' && exchange !== null && 'response' in exchange
        ? JSON.parse(String((exchange.response as { body: unknown }).body))
        : undefined;
    const versions =
      typeof body === 'object' && body !== null && 'textVersions' in body
        ? (body.textVersions as readonly {
            type: string;
            formats: { type: string; url: string }[];
          }[])
        : [];
    expect(versions.length).toBeGreaterThan(0);
    const keys = versions.map((version) => versionSourceKey(version, key));
    expect(new Set(keys).size).toBe(keys.length);
    for (const versionKey of keys) {
      expect(versionKey).toMatch(/^[a-z][a-z0-9]*$|^PLAW-|^type:/);
    }
  });
});

describe('Congress.gov actions without text (S. 3359)', () => {
  const parse = (value: unknown) => billActionItemSchema.safeParse(value);

  it.each([
    ['text absent', { actionDate: '2025-12-04', actionCode: 'Intro-S', sourceSystem: { code: 9 } }],
    ['text null', { actionDate: '2025-12-04', text: null }],
    ['text empty', { actionDate: '2025-12-04', text: '' }],
    ['text present', { actionDate: '2025-12-04', text: 'Introduced in Senate' }],
  ])('parses an action with %s', (_label, value) => {
    expect(parse(value).success).toBe(true);
  });

  it.each([
    ['a missing date', { text: 'Introduced' }],
    ['a malformed date', { actionDate: '12/04/2025', text: 'Introduced' }],
    ['a non-string text', { actionDate: '2025-12-04', text: 5 }],
    ['an impossible time', { actionDate: '2025-12-04', actionTime: '9:5', text: 'x' }],
  ])('still refuses %s', (_label, value) => {
    expect(parse(value).success).toBe(false);
  });

  const sha16 = (content: readonly unknown[]): string =>
    createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 16);

  it('keys an absent text and a null text alike, and a repeat with a #n suffix', () => {
    const [absent, nullText, again] = [
      { actionDate: '2025-12-04', actionCode: 'Intro-S', sourceSystem: { code: 9 } },
      { actionDate: '2025-12-04', actionCode: 'Intro-S', sourceSystem: { code: 9 }, text: null },
      { actionDate: '2025-12-04', actionCode: 'Intro-S', sourceSystem: { code: 9 } },
    ].map((value) => billActionItemSchema.parse(value));
    if (absent === undefined || nullText === undefined || again === undefined) {
      throw new Error('fixture actions did not parse');
    }
    const base = sha16(['2025-12-04', null, '9', 'Intro-S', null]);
    expect(actionSourceKeys([absent])).toEqual([base]);
    expect(actionSourceKeys([nullText])).toEqual([base]);
    expect(actionSourceKeys([absent, again])).toEqual([base, `${base}#2`]);
  });

  it('does not shift any other key when a text-less action is inserted in the middle', () => {
    const withText = (text: string) =>
      billActionItemSchema.parse({ actionDate: '2025-12-04', text, actionCode: '10000' });
    const textless = billActionItemSchema.parse({
      actionDate: '2025-12-04',
      actionCode: 'Intro-S',
    });
    const [first, second] = [withText('a'), withText('b')];
    if (first === undefined || second === undefined) {
      throw new Error('unreachable');
    }
    const without = actionSourceKeys([first, second]);
    const inserted = actionSourceKeys([first, textless, second]);
    expect(inserted[0]).toBe(without[0]);
    expect(inserted[2]).toBe(without[1]);
    expect(inserted[1]).not.toBe(without[0]);
  });
});
