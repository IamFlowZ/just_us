/** Open States people → legislator drafts with identifiers and seats (design §3.6, §4.2). Pure. */
import type { Chamber, LegislatorInsert, SourceKeyFields } from '@just-us/db';
import type { OpenStatesPersonDto } from '../client/dtos.js';
import { OPENSTATES_CHAMBER_BY_ORG_CLASSIFICATION } from '../constants.js';
import { formatIndianaStateDistrictCode, parseIndianaDistrictNumber } from './district-code.js';
import type { MappingIssue } from './mapping-issues.js';
import { toSlugSegment } from './names.js';
import type { OwnedColumns } from './owned-columns.js';
import { normalizePartyName } from './party.js';

/** The legislator columns the people step owns (every column but the slug and row bookkeeping). */
export type LegislatorDraftRow = OwnedColumns<
  LegislatorInsert,
  | 'level'
  | 'displayName'
  | 'givenName'
  | 'familyName'
  | 'party'
  | 'imageUrl'
  | 'websiteUrl'
  | 'email'
  | 'isActive'
  | 'sourceUrl'
  | 'sourceUpdatedAt'
  | 'raw'
> &
  SourceKeyFields;

/** Identifier schemes the Indiana ingest stores in `legislator_identifiers`. */
export type IndianaIdentifierScheme = 'openstates' | 'iga';

/** A person mapped for loading. */
export interface LegislatorDraft {
  readonly row: LegislatorDraftRow;
  /** toSlugSegment(name): 'andrea-hunley', 'jd-ford'. */
  readonly baseSlug: string;
  readonly identifiers: readonly {
    readonly scheme: IndianaIdentifierScheme;
    readonly value: string;
  }[];
  /** The current seat; null for referenced (former) members and unusable districts. */
  readonly seat: { readonly chamber: Chamber; readonly districtCode: string } | null;
  /** `other_names[].name` (also in `row.raw`): the resolver's curated aliases. */
  readonly otherNames: readonly string[];
  readonly issues: readonly MappingIssue[];
}

/** Why a person is not a legislator draft. */
export type PersonMapping =
  | { readonly kind: 'legislator'; readonly draft: LegislatorDraft }
  | {
      readonly kind: 'skipped';
      readonly personId: string;
      readonly reason: 'non-legislative-role';
    };

/** How a person reached us: the current roster, or hydration by id (former members). */
export type PersonMappingMode = 'current' | 'referenced';

const IGA_LEGISLATOR_LINK_PATTERN =
  /^https?:\/\/iga\.in\.gov\/legislative\/(\d{4})\/legislators\//i;
const HTTP_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);
const FALLBACK_SLUG = 'legislator';

const SCHEME_SEPARATOR = '://';

/**
 * A usable http(s) link. A second '://' marks two URLs glued together, which the URL parser
 * accepts (the first host gains an empty port: 'https://site.orghttps://www.site.org/s46').
 */
function isHttpUrl(value: string): boolean {
  if (value.indexOf(SCHEME_SEPARATOR) !== value.lastIndexOf(SCHEME_SEPARATOR)) {
    return false;
  }
  try {
    return HTTP_PROTOCOLS.has(new URL(value).protocol);
  } catch {
    return false;
  }
}

function emptyToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * The official IGA legislator page for the most recent session year when there is one ('Beau
 * Baird' links 2019, 2021, 2024 and 2026 pages), else the first link that is a valid http(s) URL
 * (some caucus links upstream are malformed), else null.
 */
export function chooseWebsiteUrl(links: readonly { readonly url: string }[]): string | null {
  const igaPages = links
    .map((link) => ({ url: link.url, year: IGA_LEGISLATOR_LINK_PATTERN.exec(link.url)?.[1] }))
    .filter((link): link is { url: string; year: string } => link.year !== undefined)
    .sort((left, right) => Number(right.year) - Number(left.year));
  return igaPages[0]?.url ?? links.find((link) => isHttpUrl(link.url))?.url ?? null;
}

function mapSeat(person: OpenStatesPersonDto): {
  readonly seat: LegislatorDraft['seat'];
  readonly issues: readonly MappingIssue[];
} {
  const role = person.current_role;
  const classification = role?.org_classification ?? '';
  const chamber = Object.hasOwn(OPENSTATES_CHAMBER_BY_ORG_CLASSIFICATION, classification)
    ? OPENSTATES_CHAMBER_BY_ORG_CLASSIFICATION[
        classification as keyof typeof OPENSTATES_CHAMBER_BY_ORG_CLASSIFICATION
      ]
    : null;
  if (chamber === null || role === null || role === undefined) {
    return { seat: null, issues: [] };
  }
  const districtNumber = parseIndianaDistrictNumber(role.district ?? '', chamber);
  if (!districtNumber.ok) {
    return {
      seat: null,
      issues: [{ kind: 'unusable-district', detail: `${person.id}: ${districtNumber.error}` }],
    };
  }
  return {
    seat: { chamber, districtCode: formatIndianaStateDistrictCode(chamber, districtNumber.value) },
    issues: [],
  };
}

/** True when the person's current role is a seat in the House or Senate. */
export function holdsLegislativeSeat(person: OpenStatesPersonDto): boolean {
  const classification = person.current_role?.org_classification ?? '';
  return Object.hasOwn(OPENSTATES_CHAMBER_BY_ORG_CLASSIFICATION, classification);
}

/**
 * 'current' (from /people?jurisdiction): is_active true; seat from current_role (upper → senate,
 * lower → house; '46' → IN-SD-46); executive and other roles → skipped. 'referenced' (hydration by
 * id): is_active false, no seat. Row: level 'state', source 'openstates', source_id = id,
 * display_name = name, given/family ('' → null), party normalised, image_url, email,
 * website_url = chooseWebsiteUrl(links), source_url = openstates_url, source_updated_at =
 * updated_at, raw = the person DTO (other_names included: the resolver's aliases, S1).
 * Identifiers: ('openstates', id) plus an 'iga' other_identifier when upstream has one.
 */
export function mapPerson(person: OpenStatesPersonDto, mode: PersonMappingMode): PersonMapping {
  if (mode === 'current' && !holdsLegislativeSeat(person)) {
    return { kind: 'skipped', personId: person.id, reason: 'non-legislative-role' };
  }
  const party = normalizePartyName(person.party);
  const partyIssues: readonly MappingIssue[] = party.recognized
    ? []
    : [{ kind: 'unrecognized-party', detail: `${person.id}: ${person.party}` }];
  const { seat, issues: seatIssues } =
    mode === 'current' ? mapSeat(person) : { seat: null, issues: [] };
  const igaIdentifier = person.other_identifiers.find((identifier) => identifier.scheme === 'iga');
  return {
    kind: 'legislator',
    draft: {
      row: {
        level: 'state',
        source: 'openstates',
        sourceId: person.id,
        displayName: person.name,
        givenName: emptyToNull(person.given_name),
        familyName: emptyToNull(person.family_name),
        party: emptyToNull(party.party),
        imageUrl: emptyToNull(person.image),
        websiteUrl: chooseWebsiteUrl(person.links),
        email: emptyToNull(person.email),
        isActive: mode === 'current',
        sourceUrl: emptyToNull(person.openstates_url),
        sourceUpdatedAt: new Date(person.updated_at),
        raw: person,
      },
      baseSlug: toSlugSegment(person.name) || FALLBACK_SLUG,
      identifiers: [
        { scheme: 'openstates', value: person.id },
        ...(igaIdentifier === undefined
          ? []
          : [{ scheme: 'iga' as const, value: igaIdentifier.identifier }]),
      ],
      seat,
      otherNames: person.other_names.map((otherName) => otherName.name),
      issues: [...partyIssues, ...seatIssues],
    },
  };
}
