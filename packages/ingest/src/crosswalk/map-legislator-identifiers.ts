import type { CvcMemberDataDocument } from '../federal/senate/cvc-member-data-schema.js';
import { senateInvariantError } from '../federal/senate/senate-xml-invariants.js';
import { SourceDataError } from '../federal/senate/support/ingest-errors.js';
import type {
  CongressLegislatorTermType,
  CurrentLegislators,
} from './congress-legislators-schema.js';

/** The schemes the crosswalk owns: the acceptance criterion's six plus `wikipedia`. */
export const CROSSWALK_IDENTIFIER_SCHEMES = [
  'bioguide',
  'lis',
  'govtrack',
  'opensecrets',
  'fec',
  'wikidata',
  'wikipedia',
] as const;
/** One of {@link CROSSWALK_IDENTIFIER_SCHEMES}. */
export type CrosswalkIdentifierScheme = (typeof CROSSWALK_IDENTIFIER_SCHEMES)[number];

/** One `legislator_identifiers` row the crosswalk wants to exist. */
export interface DesiredIdentifier {
  readonly legislatorId: string;
  readonly scheme: CrosswalkIdentifierScheme;
  readonly value: string;
}

/** cvc and congress-legislators name different LIS ids for one person (cvc wins). */
export interface LisDisagreement {
  readonly bioguideId: string;
  readonly cvc: string;
  readonly congressLegislators: string;
}

/** The crosswalk's pure result. */
export interface CrosswalkMapping {
  /** Ordered by bioguide id, then scheme order. */
  readonly desired: readonly DesiredIdentifier[];
  /** Our legislators found in neither file (→ counts.skipped, warn). Their bioguide row is still desired. */
  readonly legislatorsWithoutSourceRecord: readonly string[];
  /** cvc wins; warn (0 today). */
  readonly lisDisagreements: readonly LisDisagreement[];
}

const FEC_OFFICE_LETTERS = { sen: 'S', rep: 'H' } as const satisfies Record<
  CongressLegislatorTermType,
  string
>;

/**
 * The legislator_identifiers primary key is (legislator_id, scheme), so one FEC id per person: the
 * LAST id whose office letter matches the latest term (sen → 'S', rep → 'H'), else the last id,
 * else null. Young ['H0IN09070', 'S6IN00191'] → 'S6IN00191'; Stutzman (rep) ['H0IN03198',
 * 'S0IN00095'] → 'H0IN03198'.
 */
export function chooseFecCandidateId(
  fecIds: readonly string[],
  latestTermType: CongressLegislatorTermType,
): string | null {
  const officeLetter = FEC_OFFICE_LETTERS[latestTermType];
  return fecIds.findLast((fecId) => fecId.startsWith(officeLetter)) ?? fecIds.at(-1) ?? null;
}

function indexUnique<Item>(
  items: readonly Item[],
  keyOf: (item: Item) => string,
  onDuplicate: (key: string) => Error,
): ReadonlyMap<string, Item> {
  const index = new Map<string, Item>();
  for (const item of items) {
    const key = keyOf(item);
    if (index.has(key)) {
      throw onDuplicate(key);
    }
    index.set(key, item);
  }
  return index;
}

/**
 * Pure. For each EXISTING federal legislator (bioguide → id; the crosswalk never creates people):
 *   bioguide ← its own id; lis ← the cvc senator with that bioguideId (primary), else
 *   congress-legislators `id.lis`; govtrack (as text), opensecrets, wikidata, wikipedia ←
 *   congress-legislators `id.*`; fec ← chooseFecCandidateId over `id.fec` and the latest term.
 * Missing values are simply absent (House members have no lis). A bioguide or LIS id listed twice
 * in a source file throws SourceDataError ('duplicate-member').
 */
export function mapLegislatorIdentifiers(input: {
  readonly legislatorIdsByBioguide: ReadonlyMap<string, string>;
  readonly cvcSenators: CvcMemberDataDocument;
  readonly currentLegislators: CurrentLegislators;
}): CrosswalkMapping {
  const senators = input.cvcSenators.senators.senator;
  const duplicateCvc = (key: string): Error =>
    senateInvariantError({
      entity: 'cvc-member-data',
      key: 'cvc_member_data.xml',
      invariant: 'duplicate-member',
      detail: `${key} is listed twice`,
    });
  indexUnique(senators, (senator) => senator['@_lis_member_id'], duplicateCvc);
  const cvcByBioguide = indexUnique(senators, (senator) => senator.bioguideId, duplicateCvc);
  const legislatorsByBioguide = indexUnique(
    input.currentLegislators,
    (record) => record.id.bioguide,
    (key) =>
      new SourceDataError({
        source: 'congress-legislators',
        entity: 'current-legislators',
        key: 'legislators-current.json',
        invariant: 'duplicate-member',
        detail: `${key} is listed twice`,
      }),
  );

  const desired: DesiredIdentifier[] = [];
  const legislatorsWithoutSourceRecord: string[] = [];
  const lisDisagreements: LisDisagreement[] = [];
  const bioguideIds = [...input.legislatorIdsByBioguide.keys()].toSorted();
  for (const bioguideId of bioguideIds) {
    const legislatorId = input.legislatorIdsByBioguide.get(bioguideId);
    if (legislatorId === undefined) {
      continue;
    }
    const cvcLis = cvcByBioguide.get(bioguideId)?.['@_lis_member_id'];
    const record = legislatorsByBioguide.get(bioguideId);
    if (cvcLis === undefined && record === undefined) {
      legislatorsWithoutSourceRecord.push(bioguideId);
    }
    const recordLis = record?.id.lis;
    if (cvcLis !== undefined && recordLis !== undefined && cvcLis !== recordLis) {
      lisDisagreements.push({ bioguideId, cvc: cvcLis, congressLegislators: recordLis });
    }
    const latestTermType = record?.terms.at(-1)?.type;
    const values: Readonly<Record<CrosswalkIdentifierScheme, string | null | undefined>> = {
      bioguide: bioguideId,
      lis: cvcLis ?? recordLis,
      govtrack: record?.id.govtrack === undefined ? undefined : String(record.id.govtrack),
      opensecrets: record?.id.opensecrets,
      fec:
        record?.id.fec === undefined || latestTermType === undefined
          ? undefined
          : chooseFecCandidateId(record.id.fec, latestTermType),
      wikidata: record?.id.wikidata,
      wikipedia: record?.id.wikipedia,
    };
    for (const scheme of CROSSWALK_IDENTIFIER_SCHEMES) {
      const value = values[scheme];
      if (value !== undefined && value !== null && value !== '') {
        desired.push({ legislatorId, scheme, value });
      }
    }
  }
  return { desired, legislatorsWithoutSourceRecord, lisDisagreements };
}
