import { describe, expect, it } from 'vitest';
import { SourceDataError } from '../common/errors.js';
import type { BillKey } from './bill-types.js';
import {
  govInfoTextUrl,
  mediaTypeForTextUrl,
  parseGpoPackage,
  versionSourceKey,
} from './govinfo.js';

const HR1: BillKey = { congress: 119, type: 'hr', number: 1 };

describe('parseGpoPackage', () => {
  it.each([
    ['https://www.congress.gov/119/bills/hr1/BILLS-119hr1enr.htm', 'BILLS-119hr1enr', 'enr'],
    ['https://www.congress.gov/119/bills/hr1/BILLS-119hr1enr_uslm.xml', 'BILLS-119hr1enr', 'enr'],
    ['https://www.congress.gov/119/bills/hr1/BILLS-119hr1eas.pdf', 'BILLS-119hr1eas', 'eas'],
  ])('%s', (url, packageId, versionCode) => {
    expect(parseGpoPackage(url, HR1)).toEqual({ packageId, collection: 'BILLS', versionCode });
  });

  it('accepts a version code that ends in digits (a repeated stage, seen live in the M1-08 backfill)', () => {
    // H.R. 6644 (119th) lists 'eas' (2026-03-12) and 'eas2' (2026-06-22): two Senate engrossed
    // amendments. Before the fix the whole bill failed with "text format URL names …eas2".
    const hr6644: BillKey = { congress: 119, type: 'hr', number: 6644 };
    expect(
      parseGpoPackage('https://www.congress.gov/119/bills/hr6644/BILLS-119hr6644eas2.htm', hr6644),
    ).toEqual({ packageId: 'BILLS-119hr6644eas2', collection: 'BILLS', versionCode: 'eas2' });
    expect(
      versionSourceKey(
        {
          type: 'Engrossed Amendment Senate',
          formats: [{ type: 'PDF', url: 'https://x/BILLS-119hr6644eas2.pdf' }],
        },
        hr6644,
      ),
    ).toBe('eas2');
    expect(() =>
      parseGpoPackage('https://www.congress.gov/119/bills/hr6645/BILLS-119hr6645eas2.htm', hr6644),
    ).toThrow(/text format URL names BILLS-119hr6645eas2/);
  });

  it('accepts digits inside a version code (H.R. 3426 lists eh1s and rfs2, seen live)', () => {
    // H.R. 3426 (119th): 'Engrossed in House' is BILLS-119hr3426eh1s and the second 'Referred in
    // Senate' is BILLS-119hr3426rfs2. Before the fix 'eh1s' failed the whole bill's hydration.
    const hr3426: BillKey = { congress: 119, type: 'hr', number: 3426 };
    expect(
      parseGpoPackage('https://www.congress.gov/119/bills/hr3426/BILLS-119hr3426eh1s.xml', hr3426),
    ).toEqual({ packageId: 'BILLS-119hr3426eh1s', collection: 'BILLS', versionCode: 'eh1s' });
    expect(
      parseGpoPackage('https://www.congress.gov/119/bills/hr3426/BILLS-119hr3426rfs2.htm', hr3426),
    ).toEqual({ packageId: 'BILLS-119hr3426rfs2', collection: 'BILLS', versionCode: 'rfs2' });
    // The number stops at the first letter: 'BILLS-119hr3426eh1s' names H.R. 3426, never H.R. 34.
    expect(() =>
      parseGpoPackage('https://www.congress.gov/119/bills/hr34/BILLS-119hr3426eh1s.htm', {
        congress: 119,
        type: 'hr',
        number: 34,
      }),
    ).toThrow(/text format URL names BILLS-119hr3426eh1s/);
  });

  it('parses other collections without a version code', () => {
    expect(
      parseGpoPackage('https://www.congress.gov/119/plaws/publ21/PLAW-119publ21.htm', HR1),
    ).toEqual({
      packageId: 'PLAW-119publ21',
      collection: 'PLAW',
      versionCode: null,
    });
  });

  it('handles every bill type prefix, including hconres', () => {
    expect(
      parseGpoPackage('https://www.congress.gov/119/bills/hconres14/BILLS-119hconres14ih.htm', {
        congress: 119,
        type: 'hconres',
        number: 14,
      }),
    ).toMatchObject({ versionCode: 'ih' });
  });

  it('rejects a URL for another bill', () => {
    expect(() =>
      parseGpoPackage('https://www.congress.gov/119/bills/hr1235/BILLS-119hr1235ih.htm', HR1),
    ).toThrow(SourceDataError);
    expect(() =>
      parseGpoPackage('https://www.congress.gov/118/bills/hr1/BILLS-118hr1ih.htm', HR1),
    ).toThrow(/text format URL names BILLS-118hr1ih/);
  });

  it('ignores file names that are not package ids', () => {
    expect(parseGpoPackage('https://www.congress.gov/help/text.htm', HR1)).toBeUndefined();
    expect(parseGpoPackage('not a url', HR1)).toBeUndefined();
  });
});

describe('text URLs', () => {
  it('derives the GovInfo text URL', () => {
    expect(govInfoTextUrl('BILLS-119hr1ih')).toBe(
      'https://api.govinfo.gov/packages/BILLS-119hr1ih/htm',
    );
  });

  it.each([
    ['https://x/BILLS-119hr1enr.htm', 'text/html'],
    ['https://x/BILLS-119hr1enr.pdf', 'application/pdf'],
    ['https://x/BILLS-119hr1enr_uslm.xml', 'application/uslm+xml'],
    ['https://x/BILLS-119hr1enr.xml', 'application/xml'],
    ['https://x/BILLS-119hr1enr.zip', 'application/octet-stream'],
  ])('%s → %s', (url, mediaType) => {
    expect(mediaTypeForTextUrl(url)).toBe(mediaType);
  });
});

describe('versionSourceKey', () => {
  it('prefers the BILLS version code, then the package id, then the type', () => {
    expect(
      versionSourceKey(
        { type: 'Enrolled Bill', formats: [{ type: 'PDF', url: 'https://x/BILLS-119hr1enr.pdf' }] },
        HR1,
      ),
    ).toBe('enr');
    expect(
      versionSourceKey(
        { type: 'Public Law', formats: [{ type: 'PDF', url: 'https://x/PLAW-119publ21.pdf' }] },
        HR1,
      ),
    ).toBe('PLAW-119publ21');
    expect(versionSourceKey({ type: 'Engrossed Amendment Senate', formats: [] }, HR1)).toBe(
      'type:engrossed-amendment-senate',
    );
  });
});
