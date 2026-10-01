/**
 * Acceptance tests for AC2 ("People upserted with terms and districts; people missing from the API
 * are marked inactive, never deleted; `other_names` retained for vote matching") and the
 * implementer's attack-list item "roster turnover and term dates around Nov 3, 2026: what
 * start_on/end_on get written, and does a re-elected member get one continuous term or a new row?".
 */
import { legislators, seedAll, terms } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { assignLegislatorSlugs } from '../map/assign-slugs.js';
import type { LegislatorDraft } from '../map/map-person.js';
import { mapPerson } from '../map/map-person.js';
import type { ObservationWindow } from '../map/term-dates.js';
import { recordedCurrentPeople } from '../test-support/recorded-fixtures.js';
import { loadPeople, readLegislatorSlugs, readStateDistrictIds } from './load-people.js';

const access = useTestDatabase();

beforeEach(async () => {
  await seedAll(access.db);
});

function draft(overrides: {
  readonly sourceId: string;
  readonly displayName: string;
  readonly districtCode: string;
  readonly chamber: 'house' | 'senate';
  readonly otherNames?: readonly string[];
}): LegislatorDraft {
  return {
    row: {
      level: 'state',
      source: 'openstates',
      sourceId: overrides.sourceId,
      displayName: overrides.displayName,
      givenName: overrides.displayName.split(' ')[0] ?? null,
      familyName: overrides.displayName.split(' ').at(-1) ?? null,
      party: 'Democratic',
      imageUrl: null,
      websiteUrl: null,
      email: null,
      isActive: true,
      sourceUrl: null,
      sourceUpdatedAt: new Date('2026-09-27T00:00:00Z'),
      raw: {
        id: overrides.sourceId,
        other_names: (overrides.otherNames ?? []).map((name) => ({ name, note: '' })),
      },
    },
    baseSlug: overrides.sourceId.replace(/[^a-z0-9]+/gi, '-').toLowerCase(),
    identifiers: [{ scheme: 'openstates', value: overrides.sourceId }],
    seat: { chamber: overrides.chamber, districtCode: overrides.districtCode },
    otherNames: overrides.otherNames ?? [],
    issues: [],
  };
}

async function load(input: {
  readonly drafts: readonly LegislatorDraft[];
  readonly window: ObservationWindow;
  readonly deactivateMissing: boolean;
}) {
  const { existingSlugBySourceId, takenSlugs } = await readLegislatorSlugs(access.db);
  const slugs = assignLegislatorSlugs(input.drafts, existingSlugBySourceId, takenSlugs);
  return loadPeople(access.db, { ...input, slugs, mode: 'current' });
}

async function readLegislatorAndOpenTerm(sourceId: string) {
  const [legislator] = await access.db
    .select()
    .from(legislators)
    .where(and(eq(legislators.source, 'openstates'), eq(legislators.sourceId, sourceId)));
  if (legislator === undefined) {
    return { legislator: undefined, openTerm: undefined, allTerms: [] };
  }
  const allTerms = await access.db
    .select()
    .from(terms)
    .where(eq(terms.legislatorId, legislator.id));
  const openTerm = allTerms.find((term) => term.endOn === null);
  return { legislator, openTerm, allTerms };
}

const FIRST_SYNC_WINDOW: ObservationWindow = {
  previousObservedOn: null,
  observedOn: '2025-11-20',
  latestStartedSessionStartOn: '2025-11-18',
};
const TURNOVER_WINDOW: ObservationWindow = {
  previousObservedOn: '2026-10-30',
  observedOn: '2026-11-12',
  latestStartedSessionStartOn: '2025-11-18',
};

describe('loadPeople (AC2): missing from a complete roster -> inactive, closed term, never deleted', () => {
  it('marks a departed legislator inactive, closes their term inclusively, and keeps the row', async () => {
    const oldIncumbent = draft({
      sourceId: 'ocd-person/old-incumbent',
      displayName: 'Pat Old',
      districtCode: 'IN-SD-46',
      chamber: 'senate',
      otherNames: ['P. Old', 'Old, P.'],
    });
    await load({ drafts: [oldIncumbent], window: FIRST_SYNC_WINDOW, deactivateMissing: true });

    const beforeTurnover = await readLegislatorAndOpenTerm('ocd-person/old-incumbent');
    expect(beforeTurnover.legislator?.isActive).toBe(true);
    expect(beforeTurnover.openTerm).toBeDefined();

    const newWinner = draft({
      sourceId: 'ocd-person/new-winner',
      displayName: 'Sam New',
      districtCode: 'IN-SD-46',
      chamber: 'senate',
    });
    await load({ drafts: [newWinner], window: TURNOVER_WINDOW, deactivateMissing: true });

    const after = await readLegislatorAndOpenTerm('ocd-person/old-incumbent');
    expect(after.legislator).toBeDefined(); // never deleted
    expect(after.legislator?.isActive).toBe(false);
    expect(after.openTerm).toBeUndefined(); // no longer open
    const closed = after.allTerms.find((term) => term.startOn === '2025-11-18');
    // Election-attributable: the seat is treated as vacated on election day itself (inclusive last day).
    expect(closed?.endOn).toBe('2026-11-03');
    expect(closed?.removedAt).toBeNull(); // closing a term is NOT removal (design rule 6)
  });

  it('retains other_names in raw for a legislator who is now inactive (vote matching for old rolls)', async () => {
    const oldIncumbent = draft({
      sourceId: 'ocd-person/old-incumbent-2',
      displayName: 'Chris Departed',
      districtCode: 'IN-HD-07',
      chamber: 'house',
      otherNames: ['C. Departed'],
    });
    await load({ drafts: [oldIncumbent], window: FIRST_SYNC_WINDOW, deactivateMissing: true });
    await load({ drafts: [], window: TURNOVER_WINDOW, deactivateMissing: true });

    const { legislator } = await readLegislatorAndOpenTerm('ocd-person/old-incumbent-2');
    expect(legislator?.isActive).toBe(false);
    const raw = legislator?.raw as { readonly other_names: readonly { readonly name: string }[] };
    expect(raw.other_names.map((entry) => entry.name)).toEqual(['C. Departed']);
  });

  it('the new winner opens a fresh term (start_on = G+1) in the same district the old incumbent vacated (end_on = G)', async () => {
    const oldIncumbent = draft({
      sourceId: 'ocd-person/old-incumbent-3',
      displayName: 'Pat Old3',
      districtCode: 'IN-SD-04',
      chamber: 'senate',
    });
    await load({ drafts: [oldIncumbent], window: FIRST_SYNC_WINDOW, deactivateMissing: true });
    const before = await readLegislatorAndOpenTerm('ocd-person/old-incumbent-3');

    const newWinner = draft({
      sourceId: 'ocd-person/new-winner-3',
      displayName: 'Sam New3',
      districtCode: 'IN-SD-04',
      chamber: 'senate',
    });
    await load({ drafts: [newWinner], window: TURNOVER_WINDOW, deactivateMissing: true });

    const after = await readLegislatorAndOpenTerm('ocd-person/new-winner-3');
    expect(after.openTerm?.startOn).toBe('2026-11-04');
    expect(after.openTerm?.districtId).toBe(before.openTerm?.districtId); // same seat
    expect(after.openTerm?.legislatorId).not.toBe(before.legislator?.id); // a NEW row, not reused
  });

  it('a legislator absent from an INCOMPLETE roster is left alone entirely (deactivateMissing false)', async () => {
    const person = draft({
      sourceId: 'ocd-person/gate-guard',
      displayName: 'Gale Guard',
      districtCode: 'IN-HD-10',
      chamber: 'house',
    });
    await load({ drafts: [person], window: FIRST_SYNC_WINDOW, deactivateMissing: true });
    await load({ drafts: [], window: TURNOVER_WINDOW, deactivateMissing: false });

    const { legislator, openTerm } = await readLegislatorAndOpenTerm('ocd-person/gate-guard');
    expect(legislator?.isActive).toBe(true); // untouched: the gate failed, so nobody is deactivated
    expect(openTerm).toBeDefined();
    expect(openTerm?.endOn).toBeNull();
  });
});

describe('loadPeople (attack list): a re-elected member keeps ONE continuous term row, not a new one', () => {
  it('the same person observed in the same district before and after the election keeps the identical term id', async () => {
    const incumbent = draft({
      sourceId: 'ocd-person/re-elected',
      displayName: 'Robin ReElected',
      districtCode: 'IN-HD-20',
      chamber: 'house',
    });
    await load({ drafts: [incumbent], window: FIRST_SYNC_WINDOW, deactivateMissing: true });
    const before = await readLegislatorAndOpenTerm('ocd-person/re-elected');
    expect(before.openTerm?.startOn).toBe('2025-11-18');

    // Re-observed in the SAME seat after the election: this is re-election, not turnover.
    await load({ drafts: [incumbent], window: TURNOVER_WINDOW, deactivateMissing: true });
    const after = await readLegislatorAndOpenTerm('ocd-person/re-elected');

    expect(after.allTerms).toHaveLength(1); // no second row was ever opened
    expect(after.openTerm?.id).toBe(before.openTerm?.id); // literally the same row
    expect(after.openTerm?.startOn).toBe('2025-11-18'); // unchanged: continuous service
    expect(after.openTerm?.endOn).toBeNull();
    expect(after.legislator?.isActive).toBe(true);
  });

  it('a party switch in the same seat updates the existing open term rather than opening a new one', async () => {
    const member = draft({
      sourceId: 'ocd-person/switcher',
      displayName: 'Terry Switcher',
      districtCode: 'IN-HD-33',
      chamber: 'house',
    });
    await load({ drafts: [member], window: FIRST_SYNC_WINDOW, deactivateMissing: true });
    const before = await readLegislatorAndOpenTerm('ocd-person/switcher');

    const switched: LegislatorDraft = { ...member, row: { ...member.row, party: 'Republican' } };
    await load({ drafts: [switched], window: TURNOVER_WINDOW, deactivateMissing: true });
    const after = await readLegislatorAndOpenTerm('ocd-person/switcher');

    expect(after.allTerms).toHaveLength(1);
    expect(after.openTerm?.id).toBe(before.openTerm?.id);
    expect(after.openTerm?.party).toBe('Republican');
    expect(after.openTerm?.startOn).toBe('2025-11-18');
  });
});

describe('loadPeople (AC2): district string mapping end-to-end against real people', () => {
  it("loads Andrea Hunley's real senate seat (district '46') as a term on IN-SD-46", async () => {
    const hunley = recordedCurrentPeople().find((person) => person.name === 'Andrea Hunley');
    expect(hunley).toBeDefined();
    if (hunley === undefined) {
      return;
    }
    const mapped = mapPerson(hunley, 'current');
    expect(mapped.kind).toBe('legislator');
    if (mapped.kind !== 'legislator') {
      return;
    }
    await load({ drafts: [mapped.draft], window: FIRST_SYNC_WINDOW, deactivateMissing: false });
    const districtIds = await readStateDistrictIds(access.db);
    const { openTerm } = await readLegislatorAndOpenTerm(hunley.id);
    expect(openTerm?.districtId).toBe(districtIds.get('IN-SD-46'));
    expect(openTerm?.chamber).toBe('senate');
  });
});
