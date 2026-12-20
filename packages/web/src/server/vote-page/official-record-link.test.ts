import { describe, expect, it } from 'vitest';
import { WebStoredDataInvalidError } from '../errors.js';
import { OFFICIAL_RECORD_TEXTS, toOfficialRecordLink } from './official-record-link.js';

const KEY = 'test 1-1-1';

describe('toOfficialRecordLink', () => {
  it('turns the House Clerk XML into the Clerk roll-call page, unpadded (F18)', () => {
    expect(
      toOfficialRecordLink('https://clerk.house.gov/evs/2026/roll100.xml', 'congress_gov', KEY),
    ).toEqual({
      href: 'https://clerk.house.gov/Votes/2026100',
      text: OFFICIAL_RECORD_TEXTS.houseClerk,
      sourceText: 'Source: Congress.gov',
    });
    expect(
      toOfficialRecordLink('https://clerk.house.gov/evs/2026/roll005.xml', 'congress_gov', KEY)
        ?.href,
    ).toBe('https://clerk.house.gov/Votes/20265');
  });

  it('turns the Senate LIS XML into its HTML twin', () => {
    expect(
      toOfficialRecordLink(
        'https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00244.xml',
        'senate_gov',
        KEY,
      ),
    ).toEqual({
      href: 'https://www.senate.gov/legislative/LIS/roll_call_votes/vote1192/vote_119_2_00244.htm',
      text: OFFICIAL_RECORD_TEXTS.senate,
      sourceText: 'Source: U.S. Senate',
    });
  });

  it('links the Indiana General Assembly PDF as stored and says it is a PDF', () => {
    const pdf =
      'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1032/rollcalls/HB1032.8_H.pdf';
    expect(toOfficialRecordLink(pdf, 'openstates', KEY)).toEqual({
      href: pdf,
      text: OFFICIAL_RECORD_TEXTS.indianaGeneralAssembly,
      sourceText: 'Source: Open States, from the Indiana General Assembly',
    });
  });

  it('links an unrecognised web URL as stored, with a generic label', () => {
    expect(
      toOfficialRecordLink('https://clerk.house.gov/Votes/2026100', 'congress_gov', KEY),
    ).toEqual({
      href: 'https://clerk.house.gov/Votes/2026100',
      text: OFFICIAL_RECORD_TEXTS.unrecognised,
      sourceText: 'Source: Congress.gov',
    });
  });

  it('omits the section with no URL, or with a value that is not an http(s) URL', () => {
    expect(toOfficialRecordLink(null, 'senate_gov', KEY)).toBeNull();
    expect(toOfficialRecordLink('javascript:alert(1)', 'senate_gov', KEY)).toBeNull();
    expect(toOfficialRecordLink('/relative/path.xml', 'senate_gov', KEY)).toBeNull();
  });

  it('throws on a source system that never stores votes', () => {
    expect(() => toOfficialRecordLink('https://example.org/x', 'census_geocoder', KEY)).toThrow(
      WebStoredDataInvalidError,
    );
    expect(() => toOfficialRecordLink('https://example.org/x', 'house_clerk', KEY)).toThrow(
      /test 1-1-1.*house_clerk/,
    );
  });
});
