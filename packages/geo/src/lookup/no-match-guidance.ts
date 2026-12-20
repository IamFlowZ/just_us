/**
 * The approved no-match guidance (M1-14 §3.8, gate 1 on 2026-10-03) as data, so the CLI and the web
 * lookup page say the same thing. Which address lists were searched comes first, then the two things
 * that actually help: a same-side neighbor's number (same census block, so the same districts), then
 * the nearest intersection with its caution. The examples are fixed public places, never the
 * resident's input.
 */
import type { GeocoderBenchmark } from '../census/geocoder-constants.js';
import type { BenchmarksTried } from '../districts/resolve-districts.js';

/** The example address in the no-match guidance: the Indiana Statehouse, a public building. */
export const NO_MATCH_EXAMPLE_ADDRESS = '200 W Washington St, Indianapolis, IN 46204' as const;

/** The example intersection in the no-match guidance: the Statehouse corner (matched live 2026-10-02). */
export const NO_MATCH_EXAMPLE_INTERSECTION =
  'W Washington St & N Capitol Ave, Indianapolis, IN 46204' as const;

/**
 * The fixed public examples the no-match guidance prints. They are constant text, never the
 * resident's input; leak tests remove exactly these before scanning output for address fragments.
 */
export const NO_MATCH_GUIDANCE_EXAMPLES: ReadonlyArray<string> = Object.freeze([
  NO_MATCH_EXAMPLE_ADDRESS,
  NO_MATCH_EXAMPLE_INTERSECTION,
]);

/**
 * How the guidance names each benchmark's address list. Residents read "address list"; "benchmark"
 * is Census jargon.
 */
export const ADDRESS_LIST_NAMES = {
  current: 'current',
  census2020: '2020 Census',
} as const satisfies Readonly<Record<GeocoderBenchmark, string>>;

/** The approved wording, one sentence per field. */
export interface NoMatchGuidance {
  /** "The Census Geocoder found no match for that address in its current or 2020 Census address lists." */
  readonly searched: string;
  /** "Two things usually help:" */
  readonly lead: string;
  /** Each step as one sentence (or two), unwrapped: the CLI wraps step 2 at fixed points. */
  readonly steps: readonly [string, string];
  /** "PO boxes do not match; use the street address." */
  readonly closing: string;
}

/** Pure. The guidance after a no-match that searched `benchmarksTried`, in the order tried. */
export function describeNoMatchGuidance(benchmarksTried: BenchmarksTried): NoMatchGuidance {
  const listNames = benchmarksTried.map((benchmark) => ADDRESS_LIST_NAMES[benchmark]);
  const searched = `${listNames.join(' or ')} address ${listNames.length === 1 ? 'list' : 'lists'}`;
  return Object.freeze({
    searched: `The Census Geocoder found no match for that address in its ${searched}.`,
    lead: 'Two things usually help:',
    steps: Object.freeze([
      `Re-enter it with the city, state, and ZIP code, e.g. ${NO_MATCH_EXAMPLE_ADDRESS}.`,
      `Use a neighbor's house number on your side of the same block, or the nearest intersection, e.g. ${NO_MATCH_EXAMPLE_INTERSECTION}. Check the districts it shows: a street can be a district boundary, so an intersection can land on the other side.`,
    ] as const),
    closing: 'PO boxes do not match; use the street address.',
  });
}
