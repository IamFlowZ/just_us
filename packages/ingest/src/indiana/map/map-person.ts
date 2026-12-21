/** Open States people → legislator drafts with identifiers and seats (design §3.6, §4.2). Pure. */
import type { Chamber, LegislatorInsert, SourceKeyFields } from '@just-us/db';
import { type CheckedUrl, checkOptionalUrl, firstAcceptedUrl } from '../../common/rejected-url.js';
import type { OpenStatesPersonDto } from '../client/dtos.js';
import { OPENSTATES_CHAMBER_BY_ORG_CLASSIFICATION } from '../constants.js';
import { formatIndianaStateDistrictCode, parseIndianaDistrictNumber } from './district-code.js';
import { type MappingIssue, rejectedUrlIssue } from './mapping-issues.js';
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
const FALLBACK_SLUG = 'legislator';

function emptyToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * The official IGA legislator page for the most recent session year when there is one ('Beau
 * Baird' links 2019, 2021, 2024 and 2026 pages), else the first link that is a valid http(s) URL
 * (some caucus links upstream are malformed, e.g. two URLs glued together), else null. Every
 * candidate goes through `parseHttpUrl` (M2-18); the refused ones met before the chosen link are
 * reported, since they are the ones that changed what is stored.
 */
export function checkWebsiteUrl(links: readonly { readonly url: string }[]): CheckedUrl {
  const igaPages = links
    .map((link) => ({ url: link.url, year: IGA_LEGISLATOR_LINK_PATTERN.exec(link.url)?.[1] }))
    .filter((link): link is { url: string; year: string } => link.year !== undefined)
    .sort((left, right) => Number(right.year) - Number(left.year));
  const candidates = [
    ...new Set([...igaPages.map((page) => page.url), ...links.map((link) => link.url)]),
  ];
  return firstAcceptedUrl('legislator.website_url', candidates);
}

/** {@link checkWebsiteUrl}'s chosen link alone. */
export function chooseWebsiteUrl(links: readonly { readonly url: string }[]): string | null {
  return checkWebsiteUrl(links).url;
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
  const imageUrl = checkOptionalUrl('legislator.image_url', person.image);
  const websiteUrl = checkWebsiteUrl(person.links);
  const sourceUrl = checkOptionalUrl('legislator.source_url', person.openstates_url);
  const urlIssues = [...imageUrl.rejected, ...websiteUrl.rejected, ...sourceUrl.rejected].map(
    rejectedUrlIssue,
  );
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
        imageUrl: imageUrl.url,
        websiteUrl: websiteUrl.url,
        email: emptyToNull(person.email),
        isActive: mode === 'current',
        sourceUrl: sourceUrl.url,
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
      issues: [...partyIssues, ...seatIssues, ...urlIssues],
    },
  };
}
