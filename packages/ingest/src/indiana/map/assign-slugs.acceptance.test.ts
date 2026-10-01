/**
 * Acceptance tests for AC2's slug assignment ("legislators.slug"), derived from
 * docs/design/M1-06-open-states.md §3.6 ("assignLegislatorSlugs: keep existing, else base, else base
 * + short id"), independently of the implementer's own tests.
 */
import { describe, expect, it } from 'vitest';
import { assignLegislatorSlugs } from './assign-slugs.js';
import type { LegislatorDraft } from './map-person.js';

function draft(sourceId: string, baseSlug: string): LegislatorDraft {
  return {
    row: {
      level: 'state',
      source: 'openstates',
      sourceId,
      displayName: baseSlug,
      givenName: null,
      familyName: null,
      party: null,
      imageUrl: null,
      websiteUrl: null,
      email: null,
      isActive: true,
      sourceUrl: null,
      sourceUpdatedAt: new Date('2026-09-27T00:00:00Z'),
      raw: {},
    },
    baseSlug,
    identifiers: [{ scheme: 'openstates', value: sourceId }],
    seat: null,
    otherNames: [],
    issues: [],
  };
}

describe('assignLegislatorSlugs (AC2: stable public URLs)', () => {
  it('keeps an existing slug unchanged, even if the base slug would differ now', () => {
    const drafts = [draft('ocd-person/a', 'andrea-hunley')];
    const existing = new Map([['ocd-person/a', 'andrea-hunley-old-slug']]);
    const assigned = assignLegislatorSlugs(drafts, existing, new Set(['andrea-hunley-old-slug']));
    expect(assigned.get('ocd-person/a')).toBe('andrea-hunley-old-slug');
  });

  it('assigns the base slug to a brand-new legislator when it is free', () => {
    const drafts = [draft('ocd-person/b', 'jd-ford')];
    const assigned = assignLegislatorSlugs(drafts, new Map(), new Set());
    expect(assigned.get('ocd-person/b')).toBe('jd-ford');
  });

  it('falls back to base-<8 hex> when the base slug is already taken by a federal legislator', () => {
    const drafts = [draft('ocd-person/00112233-4455-6677-8899-aabbccddeeff', 'greg-walker')];
    const assigned = assignLegislatorSlugs(drafts, new Map(), new Set(['greg-walker']));
    expect(assigned.get('ocd-person/00112233-4455-6677-8899-aabbccddeeff')).toBe(
      'greg-walker-00112233',
    );
  });

  it('falls back to the full uuid hex when even the short-id slug is taken', () => {
    const sourceId = 'ocd-person/00112233-4455-6677-8899-aabbccddeeff';
    const assigned = assignLegislatorSlugs(
      [draft(sourceId, 'greg-walker')],
      new Map(),
      new Set(['greg-walker', 'greg-walker-00112233']),
    );
    expect(assigned.get(sourceId)).toBe('greg-walker-00112233445566778899aabbccddeeff');
  });

  it('resolves a collision between two NEW drafts in the same batch deterministically by source id order', () => {
    const first = draft('ocd-person/aaaaaaaa-0000-0000-0000-000000000000', 'shared-base');
    const second = draft('ocd-person/bbbbbbbb-0000-0000-0000-000000000000', 'shared-base');
    const assigned = assignLegislatorSlugs([second, first], new Map(), new Set());
    // Source-id order (lexical) decides who gets the bare base slug: 'aaaa...' sorts before 'bbbb...'.
    expect(assigned.get('ocd-person/aaaaaaaa-0000-0000-0000-000000000000')).toBe('shared-base');
    expect(assigned.get('ocd-person/bbbbbbbb-0000-0000-0000-000000000000')).toBe(
      'shared-base-bbbbbbbb',
    );
  });

  it('mixes kept and newly assigned slugs correctly across a whole roster batch', () => {
    const kept = draft('ocd-person/kept', 'kept-legislator');
    const fresh = draft('ocd-person/fresh', 'fresh-legislator');
    const existing = new Map([['ocd-person/kept', 'kept-legislator']]);
    const assigned = assignLegislatorSlugs([kept, fresh], existing, new Set(['kept-legislator']));
    expect(assigned.get('ocd-person/kept')).toBe('kept-legislator');
    expect(assigned.get('ocd-person/fresh')).toBe('fresh-legislator');
  });
});
