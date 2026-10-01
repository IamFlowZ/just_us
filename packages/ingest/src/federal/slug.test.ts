import { describe, expect, it } from 'vitest';
import { resolveLegislatorSlug, slugifyPersonName } from './slug.js';

describe('slugifyPersonName', () => {
  it.each([
    ['André Carson', 'andre-carson'],
    ['Jim Banks', 'jim-banks'],
    ['Frank J. Mrvan', 'frank-j-mrvan'],
    ['Rudy Yakym III', 'rudy-yakym-iii'],
    ["  O'Rourke,  Beto ", 'o-rourke-beto'],
  ])('%s → %s', (name, slug) => {
    expect(slugifyPersonName(name)).toBe(slug);
  });
});

describe('resolveLegislatorSlug', () => {
  const base = { candidate: 'jim-banks', bioguideId: 'B001299', takenByOthers: new Set<string>() };
  it('keeps an existing slug (URLs are permanent)', () => {
    expect(
      resolveLegislatorSlug({ ...base, candidate: 'james-banks', existingSlug: 'jim-banks' }),
    ).toBe('jim-banks');
  });
  it('uses the candidate when free', () => {
    expect(resolveLegislatorSlug({ ...base, existingSlug: undefined })).toBe('jim-banks');
  });
  it('suffixes the bioguide id on a collision', () => {
    expect(
      resolveLegislatorSlug({
        ...base,
        existingSlug: undefined,
        takenByOthers: new Set(['jim-banks']),
      }),
    ).toBe('jim-banks-b001299');
  });
  it('falls back to the bioguide id for an empty candidate', () => {
    expect(resolveLegislatorSlug({ ...base, candidate: '', existingSlug: undefined })).toBe(
      'b001299',
    );
  });
});
