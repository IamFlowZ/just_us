import { describe, expect, it } from 'vitest';
import { normalizeNameKey, toSlugSegment } from './names.js';

describe('normalizeNameKey', () => {
  it.each([
    // Roll-call PDF spellings (research §5) and their people-repo aliases.
    ['Walker G', 'walker g'],
    ['Jackson, L', 'jackson l'],
    ['Jackson, L.', 'jackson l'],
    ['Ford J.D.', 'ford jd'],
    ['Mr. Speaker', 'mr speaker'],
    ['Garcia Wilburn', 'garcia wilburn'],
    ['A.M. Hunley', 'am hunley'],
    ['Hunley, A.', 'hunley a'],
    ["Tim O'Brien", 'tim obrien'],
    ['Goss-Reaves', 'goss reaves'],
    ['Reneé Pack', 'renee pack'],
  ])('%s → %s', (name, key) => {
    expect(normalizeNameKey(name)).toBe(key);
  });

  it('makes the PDF form and the curated alias meet on one key', () => {
    expect(normalizeNameKey('Jackson, L')).toBe(normalizeNameKey('Jackson, L.'));
    expect(normalizeNameKey('Johnson, B')).toBe(normalizeNameKey('Johnson, B.'));
  });

  it('collapses runs of whitespace and trims', () => {
    expect(normalizeNameKey('  Garcia   Wilburn ,  V. ')).toBe('garcia wilburn v');
  });

  it('turns a curly apostrophe into nothing, like a straight one', () => {
    expect(normalizeNameKey('Tim O’Brien')).toBe(normalizeNameKey("Tim O'Brien"));
  });
});

describe('toSlugSegment', () => {
  it.each([
    ['J.D. Ford', 'jd-ford'],
    ['La Keisha Jackson', 'la-keisha-jackson'],
    ["Tim O'Brien", 'tim-obrien'],
    ['Lori Goss-Reaves', 'lori-goss-reaves'],
    ['Reneé Pack', 'renee-pack'],
    ['Victoria Garcia Wilburn', 'victoria-garcia-wilburn'],
  ])('%s → %s', (name, slug) => {
    expect(toSlugSegment(name)).toBe(slug);
  });

  it('is empty for a name without letters or digits', () => {
    expect(toSlugSegment(' .,- ')).toBe('');
  });
});
