import { describe, expect, it } from 'vitest';
import { recordedCurrentPeople } from '../test-support/recorded-fixtures.js';
import { assignLegislatorSlugs } from './assign-slugs.js';
import { type LegislatorDraft, mapPerson } from './map-person.js';

const HUNLEY_ID = 'ocd-person/f22b3c5a-950d-4e0c-83c8-bf9a7c005c73';

function recordedDraft(name: string): LegislatorDraft {
  const person = recordedCurrentPeople().find((candidate) => candidate.name === name);
  const mapped = person === undefined ? null : mapPerson(person, 'current');
  if (mapped?.kind !== 'legislator') {
    throw new Error(`No recorded legislator ${name}`);
  }
  return mapped.draft;
}

/** Synthetic: a copy of a real draft under another person id (a namesake). */
function namesake(draft: LegislatorDraft, sourceId: string): LegislatorDraft {
  return { ...draft, row: { ...draft.row, sourceId } };
}

describe('assignLegislatorSlugs', () => {
  const hunley = recordedDraft('Andrea Hunley');

  it('gives a new person their base slug', () => {
    expect(assignLegislatorSlugs([hunley], new Map(), new Set())).toEqual(
      new Map([[HUNLEY_ID, 'andrea-hunley']]),
    );
  });

  it('keeps an existing slug (public URLs never change)', () => {
    const slugs = assignLegislatorSlugs(
      [hunley],
      new Map([[HUNLEY_ID, 'andrea-hunley-senate']]),
      new Set(['andrea-hunley-senate']),
    );
    expect(slugs.get(HUNLEY_ID)).toBe('andrea-hunley-senate');
  });

  it('adds the first 8 hex of the person uuid when the base slug is taken (e.g. by a federal member)', () => {
    const slugs = assignLegislatorSlugs([hunley], new Map(), new Set(['andrea-hunley']));
    expect(slugs.get(HUNLEY_ID)).toBe('andrea-hunley-f22b3c5a');
  });

  it('uses the full uuid hex when the short form is taken too', () => {
    const slugs = assignLegislatorSlugs(
      [hunley],
      new Map(),
      new Set(['andrea-hunley', 'andrea-hunley-f22b3c5a']),
    );
    expect(slugs.get(HUNLEY_ID)).toBe('andrea-hunley-f22b3c5a950d4e0c83c8bf9a7c005c73');
  });

  it('throws when every candidate is taken', () => {
    expect(() =>
      assignLegislatorSlugs(
        [hunley],
        new Map(),
        new Set([
          'andrea-hunley',
          'andrea-hunley-f22b3c5a',
          'andrea-hunley-f22b3c5a950d4e0c83c8bf9a7c005c73',
        ]),
      ),
    ).toThrow(/No free slug/);
  });

  it('settles two new namesakes deterministically by source id, whatever the input order (synthetic)', () => {
    const earlier = namesake(hunley, 'ocd-person/0aaaaaaa-0000-4000-8000-000000000000');
    const forward = assignLegislatorSlugs([hunley, earlier], new Map(), new Set());
    const backward = assignLegislatorSlugs([earlier, hunley], new Map(), new Set());
    expect(forward).toEqual(backward);
    expect(forward.get(earlier.row.sourceId)).toBe('andrea-hunley');
    expect(forward.get(HUNLEY_ID)).toBe('andrea-hunley-f22b3c5a');
  });

  it('assigns 150 distinct slugs to the recorded roster', () => {
    const drafts = recordedCurrentPeople().flatMap((person) => {
      const mapped = mapPerson(person, 'current');
      return mapped.kind === 'legislator' ? [mapped.draft] : [];
    });
    const slugs = assignLegislatorSlugs(drafts, new Map(), new Set());
    expect(new Set(slugs.values()).size).toBe(150);
    expect(slugs.get('ocd-person/85b8c0cf-3df4-45a1-8c38-d220b7122226')).toBe('jd-ford');
  });
});
