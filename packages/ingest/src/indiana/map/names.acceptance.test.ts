/**
 * Acceptance tests for AC4 (card M1-06): "Vote positions resolve surname-with-disambiguator names via
 * `other_names`" — the name-key normalisation both the resolver and the fixtures depend on (design
 * §3.9). Independent of names.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { normalizeNameKey, toSlugSegment } from './names.js';

describe('normalizeNameKey (AC4 disambiguator forms)', () => {
  it('normalises "Walker G" to "walker g"', () => {
    expect(normalizeNameKey('Walker G')).toBe('walker g');
  });

  it('normalises "Jackson, L" (comma form) to "jackson l"', () => {
    expect(normalizeNameKey('Jackson, L')).toBe('jackson l');
  });

  it('normalises "Jackson, L." (with a trailing period) to the same key as "Jackson, L"', () => {
    expect(normalizeNameKey('Jackson, L.')).toBe(normalizeNameKey('Jackson, L'));
  });

  it('normalises "Ford J.D." to "ford jd"', () => {
    expect(normalizeNameKey('Ford J.D.')).toBe('ford jd');
  });

  it('normalises "Mr. Speaker" to "mr speaker"', () => {
    expect(normalizeNameKey('Mr. Speaker')).toBe('mr speaker');
  });

  it('normalises "Madam Speaker" to "madam speaker"', () => {
    expect(normalizeNameKey('Madam Speaker')).toBe('madam speaker');
  });

  it('normalises "Garcia Wilburn" (a two-word family name) without collapsing the two words', () => {
    expect(normalizeNameKey('Garcia Wilburn')).toBe('garcia wilburn');
  });

  it('strips diacritics ("Reneé Pack" -> "renee pack")', () => {
    expect(normalizeNameKey('Reneé Pack')).toBe('renee pack');
  });

  it('turns hyphens and underscores into spaces and collapses the result', () => {
    expect(normalizeNameKey('Dant--Chesser')).toBe('dant chesser');
  });

  it('collapses repeated internal whitespace', () => {
    expect(normalizeNameKey('Walker    G')).toBe('walker g');
  });

  it('is case-insensitive', () => {
    expect(normalizeNameKey('WALKER G')).toBe(normalizeNameKey('walker g'));
  });

  it('drops apostrophes so "O\'Brien" and "OBrien" would key the same', () => {
    expect(normalizeNameKey("O'Brien")).toBe('obrien');
  });
});

describe('toSlugSegment', () => {
  it('slugifies "J.D. Ford" to "jd-ford"', () => {
    expect(toSlugSegment('J.D. Ford')).toBe('jd-ford');
  });

  it('slugifies "La Keisha Jackson" to "la-keisha-jackson"', () => {
    expect(toSlugSegment('La Keisha Jackson')).toBe('la-keisha-jackson');
  });

  it('slugifies "Tim O\'Brien" to "tim-obrien" (no dangling dash from the dropped apostrophe)', () => {
    expect(toSlugSegment("Tim O'Brien")).toBe('tim-obrien');
  });

  it('never produces leading or trailing dashes', () => {
    expect(toSlugSegment('  -- Weird Name -- ')).not.toMatch(/^-|-$/);
  });
});
