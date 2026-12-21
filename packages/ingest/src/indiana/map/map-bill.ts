/**
 * The one bill mapper both adapters feed (design §3.7): an `OpenStatesBillRecord` → `bills` row,
 * its three child sets, and its votes. Pure; every derived column comes from fields both adapters
 * carry, so the API and the bulk record of one bill map to the same rows apart from `raw`,
 * `source_updated_at` and `detail_fetched_at`.
 */
import type {
  BillActionInsert,
  BillInsert,
  BillVersionInsert,
  Chamber,
  SourceKeyFields,
  SponsorshipInsert,
} from '@just-us/db';
import { selectLatestAction } from '@just-us/db';
import { err, ok, type Result } from '@just-us/shared';
import { LATEST_ACTION_TIE_BREAK_BY_SOURCE } from '../../common/latest-action-rule.js';
import { checkOptionalUrl, firstAcceptedUrl } from '../../common/rejected-url.js';
import { SPONSORSHIP_ROLES, type SponsorshipRole } from '../constants.js';
import type {
  OpenStatesActionRecord,
  OpenStatesBillRecord,
  OpenStatesVersionRecord,
} from '../records/bill-record.js';
import {
  type PreviousPositionResolutions,
  resolveSponsor,
} from '../resolve/resolve-vote-positions.js';
import type { VoterDirectory } from '../resolve/voter-directory.js';
import { parseIndianaBillIdentifier } from './bill-identifier.js';
import { isIsoDate } from './calendar-dates.js';
import { type IndianaDigestDraft, mapDigest } from './map-digest.js';
import {
  chamberOfOrganization,
  mapVoteRecord,
  type UnresolvedVoterName,
  type VoteBundle,
  type VoterChamberCorrection,
} from './map-vote.js';
import { type BillMappingFailure, type MappingIssue, rejectedUrlIssue } from './mapping-issues.js';
import type { MotionKindBasis } from './motion-kind.js';
import { normalizeNameKey } from './names.js';
import type { OwnedColumns } from './owned-columns.js';
import { parseIgaPrintVersion } from './version-key.js';

/** The `bills` columns the Indiana ingest owns (not status or significance: later stages own them). */
export type IndianaBillRow = OwnedColumns<
  BillInsert,
  | 'level'
  | 'sessionId'
  | 'chamber'
  | 'billType'
  | 'number'
  | 'identifier'
  | 'slug'
  | 'title'
  | 'subjects'
  | 'introducedOn'
  | 'latestActionOn'
  | 'latestActionText'
  | 'detailFetchedAt'
  | 'sourceUrl'
  | 'sourceUpdatedAt'
  | 'raw'
> &
  SourceKeyFields;

/** The `sponsorships` columns the Indiana ingest owns (Indiana has no sponsorship dates). */
export type IndianaSponsorshipRow = OwnedColumns<
  SponsorshipInsert,
  'legislatorId' | 'sponsorName' | 'role' | 'isPrimary' | 'chamber' | 'sourceKey'
>;

/** The `bill_actions` columns the Indiana ingest owns. */
export type IndianaBillActionRow = OwnedColumns<
  BillActionInsert,
  | 'sequence'
  | 'actedOn'
  | 'actedAt'
  | 'chamber'
  | 'description'
  | 'classification'
  | 'sourceKey'
  | 'raw'
>;

/** The `bill_versions` columns the Indiana ingest owns (not the text columns: M3 owns them). */
export type IndianaBillVersionRow = OwnedColumns<
  BillVersionInsert,
  'sequence' | 'sourceKey' | 'name' | 'publishedOn' | 'links' | 'textUrl'
>;

/** Everything one bill writes. */
export interface BillBundle {
  readonly bill: IndianaBillRow;
  readonly sponsorships: readonly IndianaSponsorshipRow[];
  readonly actions: readonly IndianaBillActionRow[];
  readonly versions: readonly IndianaBillVersionRow[];
  /** null ⇔ record.votes null: the vote set was not provided and stored votes stay untouched. */
  readonly votes: readonly VoteBundle[] | null;
  /** The LSA digest of the bill's latest version (M2-11), or why there is none. */
  readonly digest: IndianaDigestDraft;
  /** Sponsor and voter ids absent from the directory → hydration. */
  readonly referencedPersonIds: readonly string[];
  readonly issues: readonly MappingIssue[];
  readonly unresolvedVoterNames: readonly UnresolvedVoterName[];
  readonly unresolvedSponsorships: number;
  /** How each kept vote's motion kind was decided. */
  readonly motionKindBases: readonly MotionKindBasis[];
  /** M2-14. Of the kept votes (a dropped duplicate vote contributes none). */
  readonly chamberCorrections: readonly VoterChamberCorrection[];
}

/** What the mapper needs besides the record. */
export interface BillMappingContext {
  readonly sessionId: string;
  readonly sessionIdentifier: string;
  readonly directory: VoterDirectory;
  /** Sticky resolutions of the bill's stored positions (§3.9 step 4). */
  readonly previous: PreviousPositionResolutions;
}

const IGA_BILL_PAGE_PREFIX = 'https://iga.in.gov/legislative/';
const PDF_MEDIA_TYPE = 'application/pdf';
const ISO_DATE_LENGTH = 'YYYY-MM-DD'.length;

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

function otherChamber(chamber: Chamber): Chamber {
  return chamber === 'house' ? 'senate' : 'house';
}

function isSponsorshipRole(role: string): role is SponsorshipRole {
  return Object.hasOwn(SPONSORSHIP_ROLES, role);
}

function failure(
  record: OpenStatesBillRecord,
  kind: BillMappingFailure['kind'],
  message: string,
): Result<never, BillMappingFailure> {
  return err({
    kind,
    openstatesBillId: record.openstatesBillId,
    identifier: record.identifier,
    message,
  });
}

function mapActions(
  actions: readonly OpenStatesActionRecord[],
): Result<
  readonly IndianaBillActionRow[],
  { readonly kind: 'action-date' | 'duplicate-action-order'; readonly message: string }
> {
  const seenOrders = new Set<number>();
  const rows: IndianaBillActionRow[] = [];
  for (const action of [...actions].sort((left, right) => left.order - right.order)) {
    const actedOn = action.date.trim().slice(0, ISO_DATE_LENGTH);
    if (!isIsoDate(actedOn)) {
      return err({
        kind: 'action-date',
        message: `action ${action.order} has date "${action.date}"`,
      });
    }
    if (seenOrders.has(action.order)) {
      return err({
        kind: 'duplicate-action-order',
        message: `two actions have order ${action.order}`,
      });
    }
    seenOrders.add(action.order);
    rows.push({
      sequence: action.order,
      actedOn,
      actedAt: null,
      chamber: chamberOfOrganization(action.organizationClassification),
      description: action.description,
      classification: [...action.classification],
      sourceKey: `order:${action.order}`,
      raw: action.raw,
    });
  }
  return ok(rows);
}

interface VersionKeyCandidate {
  readonly version: OpenStatesVersionRecord;
  readonly printName: string | null;
  readonly printNumber: number | null;
}

/**
 * Versions keyed by IGA print name (the lowest-numbered print among the version's PDF links, so
 * link order and a later second link do not change the key), else `note:…|date:…`; a repeated key
 * gets `#2`, `#3`…. Sequence = rank by print number, then (date, note).
 */
function mapVersions(
  versions: readonly OpenStatesVersionRecord[],
  billSourceId: string,
): { readonly rows: readonly IndianaBillVersionRow[]; readonly issues: readonly MappingIssue[] } {
  const candidates = versions.map((version): VersionKeyCandidate => {
    const [lowest] = version.links
      .map((link) => parseIgaPrintVersion(link.url))
      .filter((print) => print !== null)
      .sort(
        (left, right) =>
          left.printNumber - right.printNumber || compareCodeUnits(left.name, right.name),
      );
    return {
      version,
      printName: lowest?.name ?? null,
      printNumber: lowest?.printNumber ?? null,
    };
  });
  const ordered = [...candidates].sort(
    (left, right) =>
      (left.printNumber ?? Number.MAX_SAFE_INTEGER) -
        (right.printNumber ?? Number.MAX_SAFE_INTEGER) ||
      compareCodeUnits(left.version.date, right.version.date) ||
      compareCodeUnits(left.version.note, right.version.note),
  );
  const issues: MappingIssue[] = [];
  const usedKeys = new Map<string, number>();
  const rows = ordered.map((candidate, index): IndianaBillVersionRow => {
    // The version key reads every link (keys stay stable); only checked links are stored (M2-18).
    const links = candidate.version.links.flatMap((link) => {
      const checked = checkOptionalUrl('bill_version.links.url', link.url);
      issues.push(...checked.rejected.map(rejectedUrlIssue));
      return checked.url === null ? [] : [{ mediaType: link.mediaType, url: checked.url }];
    });
    const baseKey =
      candidate.printName ?? `note:${candidate.version.note}|date:${candidate.version.date}`;
    if (candidate.printName === null) {
      issues.push({ kind: 'version-key-fallback', detail: `${billSourceId}: ${baseKey}` });
    }
    const occurrence = (usedKeys.get(baseKey) ?? 0) + 1;
    usedKeys.set(baseKey, occurrence);
    const sourceKey = occurrence === 1 ? baseKey : `${baseKey}#${occurrence}`;
    if (occurrence > 1 && candidate.printName !== null) {
      issues.push({ kind: 'version-key-fallback', detail: `${billSourceId}: ${sourceKey}` });
    }
    const published = candidate.version.date.trim().slice(0, ISO_DATE_LENGTH);
    return {
      sequence: index + 1,
      sourceKey,
      name: candidate.version.note,
      publishedOn: isIsoDate(published) ? published : null,
      links: links.map((link) => ({ media_type: link.mediaType, url: link.url })),
      textUrl: links.find((link) => link.mediaType === PDF_MEDIA_TYPE)?.url ?? null,
    };
  });
  return { rows, issues };
}

/**
 * Maps one bill. Failures (identifier, origin chamber, action dates or orders, a vote's chamber or
 * date, conflicting duplicates) are fatal for this bill only; everything else is an issue.
 */
export function mapBillRecord(
  record: OpenStatesBillRecord,
  context: BillMappingContext,
): Result<BillBundle, BillMappingFailure> {
  const identifier = parseIndianaBillIdentifier(record.identifier);
  if (!identifier.ok) {
    return failure(record, 'bill-identifier', identifier.error);
  }
  const chamber = chamberOfOrganization(record.originOrganizationClassification);
  if (chamber === null) {
    return failure(
      record,
      'origin-chamber',
      `origin organization "${record.originOrganizationClassification}" is not a chamber`,
    );
  }
  const actions = mapActions(record.actions);
  if (!actions.ok) {
    return failure(record, actions.error.kind, actions.error.message);
  }
  const issues: MappingIssue[] = [];
  const referencedPersonIds = new Set<string>();

  // Sponsorships: chamber from the Indiana role rule, legislator via the fail-closed resolver.
  const sponsorshipsByKey = new Map<string, IndianaSponsorshipRow>();
  let unresolvedSponsorships = 0;
  for (const sponsorship of record.sponsorships) {
    const role = sponsorship.classification;
    const known = isSponsorshipRole(role);
    if (!known) {
      issues.push({ kind: 'unknown-sponsorship-role', detail: `${record.identifier}: ${role}` });
    }
    const sponsorChamber = known
      ? SPONSORSHIP_ROLES[role].chamberOfOrigin
        ? chamber
        : otherChamber(chamber)
      : null;
    const resolution = resolveSponsor(context.directory, sponsorship, sponsorChamber);
    if (resolution.kind === 'unresolved') {
      unresolvedSponsorships += 1;
      issues.push({
        kind: 'unresolved-sponsor',
        detail: `${record.identifier}: ${sponsorship.name} (${resolution.reason})`,
      });
      if (resolution.reason === 'unknown-person-id' && sponsorship.personId !== null) {
        referencedPersonIds.add(sponsorship.personId);
      }
    }
    const personKey =
      resolution.kind === 'resolved'
        ? resolution.personId
        : (sponsorship.personId ?? `name:${normalizeNameKey(sponsorship.name)}`);
    const sourceKey = `${role}:${personKey}`;
    if (sponsorshipsByKey.has(sourceKey)) {
      issues.push({
        kind: 'duplicate-sponsorship-dropped',
        detail: `${record.identifier}: ${sourceKey}`,
      });
      continue;
    }
    sponsorshipsByKey.set(sourceKey, {
      legislatorId: resolution.kind === 'resolved' ? resolution.legislatorId : null,
      sponsorName: sponsorship.name,
      role,
      isPrimary: sponsorship.primary,
      chamber: sponsorChamber,
      sourceKey,
    });
  }

  const versions = mapVersions(record.versions, record.openstatesBillId);
  issues.push(...versions.issues);

  const digest = mapDigest(record.abstracts, record.title);
  issues.push(
    ...digest.issues.map((issue) => ({
      ...issue,
      detail: `${record.identifier}: ${issue.detail}`,
    })),
  );

  // Votes: one bundle per natural key; identical duplicates dropped, conflicting ones fatal.
  let votes: VoteBundle[] | null = null;
  const unresolvedVoterNames: UnresolvedVoterName[] = [];
  const motionKindBases: MotionKindBasis[] = [];
  const chamberCorrections: VoterChamberCorrection[] = [];
  if (record.votes !== null) {
    const bundlesByKey = new Map<string, VoteBundle>();
    for (const vote of record.votes) {
      const mapped = mapVoteRecord(vote, {
        sessionId: context.sessionId,
        sessionIdentifier: context.sessionIdentifier,
        billSourceId: record.openstatesBillId,
        actions: record.actions,
        directory: context.directory,
        previous: context.previous,
      });
      if (!mapped.ok) {
        return failure(record, mapped.error.kind, mapped.error.message);
      }
      const { bundle } = mapped.value;
      const existing = bundlesByKey.get(bundle.vote.sourceId);
      if (existing !== undefined) {
        if (existing.vote.contentSha256 !== bundle.vote.contentSha256) {
          return failure(
            record,
            'conflicting-duplicate-vote',
            `two different vote events share the key ${bundle.vote.sourceId}`,
          );
        }
        issues.push({
          kind: 'duplicate-vote-dropped',
          detail: `${record.identifier}: ${bundle.vote.sourceId}`,
        });
        continue;
      }
      bundlesByKey.set(bundle.vote.sourceId, bundle);
      issues.push(...mapped.value.issues);
      unresolvedVoterNames.push(...mapped.value.unresolvedVoterNames);
      motionKindBases.push(mapped.value.motionKindBasis);
      chamberCorrections.push(...mapped.value.chamberCorrections);
      for (const personId of mapped.value.referencedPersonIds) {
        referencedPersonIds.add(personId);
      }
    }
    votes = [...bundlesByKey.values()];
  }

  const firstAction = actions.value[0];
  // Newest by date, not last by upstream order: Indiana's `order` is not date-ordered (HB 1001 2026).
  const latestAction = selectLatestAction(
    actions.value,
    LATEST_ACTION_TIE_BREAK_BY_SOURCE.openstates,
  );
  const igaPage = record.sources.find((source) => source.url.startsWith(IGA_BILL_PAGE_PREFIX));
  const sourceUrl = firstAcceptedUrl('bill.source_url', [igaPage?.url, record.openstatesUrl]);
  issues.push(...sourceUrl.rejected.map(rejectedUrlIssue));
  return ok({
    bill: {
      level: 'state',
      source: 'openstates',
      sourceId: record.openstatesBillId,
      sessionId: context.sessionId,
      chamber,
      billType: identifier.value.billType,
      number: identifier.value.number,
      identifier: identifier.value.display,
      slug: `${identifier.value.billType}-${identifier.value.number}-${context.sessionIdentifier}`,
      title: record.title,
      subjects: [...record.subjects],
      introducedOn: firstAction?.actedOn ?? null,
      latestActionOn: latestAction?.actedOn ?? null,
      latestActionText: latestAction?.description ?? null,
      detailFetchedAt: new Date(record.fetchedAt),
      sourceUrl: sourceUrl.url,
      sourceUpdatedAt: record.updatedAt === null ? null : new Date(record.updatedAt),
      raw: record.raw,
    },
    sponsorships: [...sponsorshipsByKey.values()],
    actions: actions.value,
    versions: versions.rows,
    votes,
    digest: digest.digest,
    referencedPersonIds: [...referencedPersonIds],
    issues,
    unresolvedVoterNames,
    unresolvedSponsorships,
    motionKindBases,
    chamberCorrections,
  });
}
