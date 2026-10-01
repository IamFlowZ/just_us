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
