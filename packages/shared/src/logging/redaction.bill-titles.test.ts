import { describe, expect, it } from 'vitest';
import { scrubStreetAddresses } from './redaction.js';
import {
  type BillTitleSample,
  billDisplayForm,
  DISPLAY_FORM_FALSE_POSITIVE_IDENTIFIERS,
  loadBillTitleSamples,
  TITLE_ALONE_ALTERED_IDENTIFIERS,
} from './testing/bill-title-samples.js';

/**
 * False-positive regression for the street-address scrubber against real bill titles (M1-11, card
 * AC 2; design §3.2 and §8.2).
 *
 * Fixture: `fixtures/bill-title-samples.json`, recorded 2026-12-21 with a read-only query on dev
 * `justus`:
 *   select s.name as session, b.identifier, b.title
 *   from bills b join legislative_sessions s on s.id = b.session_id
 *   where (s.level = 'federal' and s.identifier = '119') or (s.level = 'state' and s.identifier = '2026')
 * (3,928 bills: 2,993 federal, 935 Indiana), trimmed to 1,414 titles containing a digit run, a
 * street-type word, a spelled number word, Box, Unit, PSC, APO, FPO or USS, plus every title the
 * scrubber altered alone or in display form.
 *
 * Measured: the title alone is altered for 6 bills, all real addresses or numbered routes in
 * post-office and road-naming titles. The display form `"<identifier> <title>"` is altered for 18:
 * those 6 plus 12 false positives ("Main Street … Act" titles and "Dr." honorifics), because a
 * strong street beats the legislative-number prefix. Accepted, not tuned, after this trace (design
 * §3.2, on main 7273cc2):
 * - no logger call logs a bill title (the only `title`/`identifier` hits are
 *   `legislator-crosswalk.ts:139,149`, which log counts and errors);
 * - the three templates that join an identifier and a title (`render-lookup-report.ts:131,138`,
 *   `web/src/server/legislator-page-model.ts:453`) write CLI stdout and page HTML, not log lines;
 * - no error message or context is built from a title, and zod issue messages carry no values.
 * A new address alternative that alters one more title fails here.
 */

const samples = loadBillTitleSamples();

function isAltered(text: string): boolean {
  return scrubStreetAddresses(text) !== text;
}

function identifiersWhere(predicate: (sample: BillTitleSample) => boolean): readonly string[] {
  return samples.rows
    .filter(predicate)
    .map((sample) => sample.identifier)
    .sort();
}

describe('scrubStreetAddresses — real bill titles (false positives)', () => {
  it('reads a fixture recorded from the whole 119th Congress and Indiana 2026 set', () => {
    expect(samples.universeBillCount).toBe(3_928);
    expect(new Set(samples.rows.map((sample) => sample.session))).toEqual(
      new Set(['119th Congress', '2026 Regular Session']),
    );
  });

  it('alters the title alone for exactly the 6 known address-bearing titles', () => {
    const altered = identifiersWhere((sample) => isAltered(sample.title));
    expect(altered).toHaveLength(6);
    expect(altered).toEqual([...TITLE_ALONE_ALTERED_IDENTIFIERS].sort());
  });

  it('alters the display form "<identifier> <title>" for exactly the 18 known bills', () => {
    const altered = identifiersWhere((sample) => isAltered(billDisplayForm(sample)));
    expect(altered).toHaveLength(18);
    expect(altered).toEqual(
      [...TITLE_ALONE_ALTERED_IDENTIFIERS, ...DISPLAY_FORM_FALSE_POSITIVE_IDENTIFIERS].sort(),
    );
  });

  it.each(DISPLAY_FORM_FALSE_POSITIVE_IDENTIFIERS)(
    'keeps the title of %s whole when it stands alone (only the display form is a false positive)',
    (identifier) => {
      const sample = samples.rows.find((row) => row.identifier === identifier);
      expect(sample).toBeDefined();
      if (sample !== undefined) {
        expect(scrubStreetAddresses(sample.title)).toBe(sample.title);
      }
    },
  );
});
