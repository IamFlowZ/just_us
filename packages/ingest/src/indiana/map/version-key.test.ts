import { describe, expect, it } from 'vitest';
import { parseIgaPrintVersion } from './version-key.js';

describe('parseIgaPrintVersion', () => {
  it('reads the print name and number from a real IGA version PDF URL', () => {
    expect(
      parseIgaPrintVersion(
        'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1032/HB1032.02.COMH.pdf',
      ),
    ).toEqual({ name: 'HB1032.02.COMH', printNumber: 2 });
  });

  it.each([
    [
      'https://iga.in.gov/pdf-documents/124/2026/senate/resolutions/SR0019/SR0019.01.INTR.pdf',
      'SR0019.01.INTR',
    ],
    [
      'https://iga.in.gov/pdf-documents/124/2026/senate/resolutions/SC0007/SC0007.01.INTR.pdf',
      'SC0007.01.INTR',
    ],
    [
      'https://iga.in.gov/pdf-documents/124/2026/house/resolutions/HC0010/HC0010.01.INTR.pdf',
      'HC0010.01.INTR',
    ],
    [
      'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1065/HB1065.05.ENGS.pdf',
      'HB1065.05.ENGS',
    ],
  ])('resolution and bill prints: %s', (url, name) => {
    expect(parseIgaPrintVersion(url)?.name).toBe(name);
  });

  it('upper-cases the name (the key) whatever the URL case', () => {
    expect(
      parseIgaPrintVersion(
        'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1032/hb1032.02.comh.PDF',
      ),
    ).toEqual({ name: 'HB1032.02.COMH', printNumber: 2 });
  });

  it.each([
    // A real fiscal-note document link: not a print version.
    'https://api.iga.in.gov/2026/fiscal-notes/SB0040.01.INTR/SB0040.01.INTR.FN001?format=pdf',
    'https://iga.in.gov/legislative/2026/bills/house/1065',
    'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1065/rollcalls/HB1065.231_S.pdf',
    'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1065/HB1065.5.ENGS.pdf',
    'not a url',
    '',
  ])('returns null for %j', (url) => {
    expect(parseIgaPrintVersion(url)).toBeNull();
  });
});
