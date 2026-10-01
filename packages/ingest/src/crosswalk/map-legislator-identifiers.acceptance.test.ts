/**
 * Independent acceptance test for card M1-05's first acceptance criterion:
 * "Crosswalk loads lis, bioguide, govtrack, opensecrets, fec, wikidata identifiers into
 * legislator_identifiers for current senators; Young = S391 and Banks = S429 resolve",
 * plus the attack-list scenario "an identifier whose legislator does not exist [in our tracked
 * set]" (senate.gov and congress-legislators both know Alsobrooks and Armstrong; we do not track
 * them, so the crosswalk must not invent identifier rows for them). Derived directly from the
 * recorded fixtures and docs/design/M1-05-senate-votes.md §3.11 / §9, independent of
 * map-legislator-identifiers.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { readFixtureJson } from '../federal/senate/testing/fixture-documents.js';
import { fixtureCvcMemberData } from '../federal/senate/testing/fixture-votes.js';
import {
  CONGRESS_LEGISLATORS_CURRENT_URL,
  currentLegislatorsSchema,
} from './congress-legislators-schema.js';
import {
  CROSSWALK_IDENTIFIER_SCHEMES,
  mapLegislatorIdentifiers,
} from './map-legislator-identifiers.js';

const YOUNG_ID = 'legislator-id-young';
const BANKS_ID = 'legislator-id-banks';

const currentLegislators = readFixtureJson(
  new URL(CONGRESS_LEGISLATORS_CURRENT_URL),
  currentLegislatorsSchema,
);

describe('mapLegislatorIdentifiers: acceptance criterion 1 (Young/Banks resolve)', () => {
  const mapping = mapLegislatorIdentifiers({
    legislatorIdsByBioguide: new Map([
      ['Y000064', YOUNG_ID],
      ['B001299', BANKS_ID],
    ]),
    cvcSenators: fixtureCvcMemberData(),
    currentLegislators,
  });

  function rowsFor(legislatorId: string): ReadonlySet<string> {
    return new Set(
      mapping.desired
        .filter((row) => row.legislatorId === legislatorId)
        .map((row) => `${row.scheme}=${row.value}`),
    );
  }

  it('every acceptance-criterion scheme is present for Young, keyed by lis S391', () => {
    const rows = rowsFor(YOUNG_ID);
    expect(rows.has('lis=S391')).toBe(true);
    expect(rows.has('bioguide=Y000064')).toBe(true);
    expect(rows.has('govtrack=412428')).toBe(true);
    expect(rows.has('opensecrets=N00030670')).toBe(true);
    expect(rows.has('fec=S6IN00191')).toBe(true);
    expect(rows.has('wikidata=Q25483')).toBe(true);
  });

  it('every acceptance-criterion scheme is present for Banks, keyed by lis S429', () => {
    const rows = rowsFor(BANKS_ID);
    expect(rows.has('lis=S429')).toBe(true);
    expect(rows.has('bioguide=B001299')).toBe(true);
    expect(rows.has('govtrack=412702')).toBe(true);
    expect(rows.has('opensecrets=N00037185')).toBe(true);
    expect(rows.has('fec=S4IN00196')).toBe(true);
    expect(rows.has('wikidata=Q16146788')).toBe(true);
  });

  it('writes exactly the six named schemes plus wikipedia for both senators, and no more', () => {
    const schemesFor = (legislatorId: string): readonly string[] =>
      mapping.desired
        .filter((row) => row.legislatorId === legislatorId)
        .map((row) => row.scheme)
        .toSorted();
    expect(schemesFor(YOUNG_ID)).toEqual([...CROSSWALK_IDENTIFIER_SCHEMES].toSorted());
    expect(schemesFor(BANKS_ID)).toEqual([...CROSSWALK_IDENTIFIER_SCHEMES].toSorted());
  });

  it('attack: an identifier whose legislator does not exist in our system is never produced', () => {
    // The fixtures also carry Alsobrooks (S428) and Armstrong (S440) — real senators, present in
    // both cvc_member_data.xml and legislators-current.json — but we track only Indiana's
    // delegation. Since `legislatorIdsByBioguide` never mentions them, no desired row may name
    // their LIS id or their bioguide: the crosswalk must not create a dangling identifier for a
    // legislator we do not have.
    const values = new Set(mapping.desired.map((row) => row.value));
    expect(values.has('S428')).toBe(false);
    expect(values.has('S440')).toBe(false);
    expect(values.has('A000382')).toBe(false);
    expect(values.has('A000383')).toBe(false);
    // And the two are not silently folded into "found in neither file" either — they ARE in the
    // files, they are simply out of scope, which is a different, unlogged case.
    expect(mapping.legislatorsWithoutSourceRecord).toEqual([]);
  });
});
