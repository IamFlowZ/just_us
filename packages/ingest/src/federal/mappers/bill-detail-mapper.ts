/**
 * Hydration: a bill detail and its sub-resources → the full bill row, tracked-state sponsorships,
 * actions, versions (with GovInfo text URLs) and CRS summary drafts. Pure.
 */
import { type Chamber, selectLatestAction } from '@just-us/db';
import { type HttpSuccess, sha256Hex } from '@just-us/shared';
import { SourceDataError } from '../../common/errors.js';
import { LATEST_ACTION_TIE_BREAK_BY_SOURCE } from '../../common/latest-action-rule.js';
import { checkOptionalUrl, type RejectedUrl } from '../../common/rejected-url.js';
import {
  type BillKey,
  billKeyFromParts,
  billSourceId,
  billWebUrl,
  isSameBill,
} from '../bill-types.js';
import type {
  BillActionItem,
  BillCosponsor,
  BillDetail,
  BillSummaryItem,
  BillTextVersion,
} from '../congress-gov/schemas/bills.js';
import { easternCalendarDate, easternWallTimeToInstant, isWallTime } from '../eastern-time.js';
import {
  govInfoTextUrl,
  mediaTypeForTextUrl,
  packageOfVersion,
  versionSourceKey,
} from '../govinfo.js';
import { billIdentityRow } from './bill-identity.js';
import { type CrsSummaryDraft, mapCrsSummaries } from './crs-summary-mapper.js';
import type {
  BillActionDraft,
  BillVersionDraft,
  HydratedBillRow,
  SponsorshipDraft,
} from './records.js';
import { sponsorshipSourceKey } from './sponsorship-keys.js';

/** Everything one hydration fetched. */
export interface HydrationBundle {
  /** What was requested; the detail must agree. */
  readonly key: BillKey;
  /** `meta.fetchedAt` becomes `detail_fetched_at`. */
  readonly detail: HttpSuccess<BillDetail>;
  /** [] (not fetched) when the detail has no cosponsors container. */
  readonly cosponsors: readonly BillCosponsor[];
  readonly actions: readonly BillActionItem[];
  readonly textVersions: readonly BillTextVersion[];
  readonly summaries: readonly BillSummaryItem[];
}

/** A hydrated bill, ready for one transaction. */
export interface HydratedBillRecord {
  readonly bill: HydratedBillRow;
  /** Tracked-state sponsors and cosponsors (withdrawn cosponsors kept, with `withdrawn_on`). */
  readonly sponsorships: readonly SponsorshipDraft[];
  readonly actions: readonly BillActionDraft[];
  readonly versions: readonly BillVersionDraft[];
  readonly crsSummaries: readonly CrsSummaryDraft[];
  /** CRS summaries with no version to attach to yet (the bill has no text versions). */
  readonly deferredSummaryCount: number;
  /** Tracked-state sponsorships whose bioguide is not a legislator yet. */
  readonly unresolvedCount: number;
  /** M2-18 U2. Source URLs refused: a version link dropped, or source_url replaced by the built page URL. */
  readonly rejectedUrls: readonly RejectedUrl[];
}

/** Context of {@link mapHydratedBill}. */
export interface HydrationContext {
  readonly sessionId: string;
  /** Legislator ids by bioguide id. */
  readonly legislatorIds: ReadonlyMap<string, string>;
  /** Only sponsors and cosponsors from this state are stored ('IN'). */
  readonly stateCode: string;
}

/** `sourceSystem.code` → chamber ('9' is the Library of Congress). */
export const ACTION_SOURCE_SYSTEM_CHAMBERS = {
  '0': 'senate',
  '1': 'house',
  '2': 'house',
  '9': null,
} as const satisfies Readonly<Record<string, Chamber | null>>;

const ACTION_KEY_HEX_LENGTH = 16;
const CAMEL_CASE_BOUNDARY = /([a-z0-9])([A-Z])/g;
const NON_SLUG_CHARACTERS = /[^a-z0-9]+/g;
const EDGE_DASHES = /^-+|-+$/g;
const SENATE_SOURCE_NAME = /senate/i;
const HOUSE_SOURCE_NAME = /house/i;

function isKnownSourceSystemCode(code: string): code is keyof typeof ACTION_SOURCE_SYSTEM_CHAMBERS {
  return Object.hasOwn(ACTION_SOURCE_SYSTEM_CHAMBERS, code);
}

/** The chamber of an action: by source-system code, else by name (Senate actions carry no code). */
export function actionChamber(action: BillActionItem): Chamber | null {
  const code = action.sourceSystem?.code;
  if (code !== null && code !== undefined) {
    const text = String(code);
    return isKnownSourceSystemCode(text) ? ACTION_SOURCE_SYSTEM_CHAMBERS[text] : null;
  }
  const name = action.sourceSystem?.name ?? '';
  if (SENATE_SOURCE_NAME.test(name)) {
    return 'senate';
  }
  return HOUSE_SOURCE_NAME.test(name) ? 'house' : null;
}

/** 'BecameLaw' → 'became-law', 'IntroReferral' → 'intro-referral', 'Floor' → 'floor'. */
export function actionClassification(type: string | null | undefined): readonly string[] {
  if (type === null || type === undefined || type.trim() === '') {
    return [];
  }
  const kebab = type
    .replace(CAMEL_CASE_BOUNDARY, '$1-$2')
    .toLowerCase()
    .replace(NON_SLUG_CHARACTERS, '-')
    .replace(EDGE_DASHES, '');
  return kebab === '' ? [] : [kebab];
}

/**
 * Content keys: the first 16 hex of sha256(JSON [actionDate, actionTime, sourceSystem.code,
 * actionCode, text]), absent values as null; repeats get '#2', '#3' in source order. An action
 * inserted in the middle does not shift the other keys.
 */
export function actionSourceKeys(actions: readonly BillActionItem[]): readonly string[] {
  const seen = new Map<string, number>();
  return actions.map((action) => {
    const code = action.sourceSystem?.code;
    const content = JSON.stringify([
      action.actionDate,
      action.actionTime ?? null,
      code === null || code === undefined ? null : String(code),
      action.actionCode ?? null,
      // An absent text hashes as null, exactly as JSON.stringify writes undefined in an array.
      action.text ?? null,
    ]);
    const hash = sha256Hex(new TextEncoder().encode(content)).slice(0, ACTION_KEY_HEX_LENGTH);
    const occurrence = (seen.get(hash) ?? 0) + 1;
    seen.set(hash, occurrence);
    return occurrence === 1 ? hash : `${hash}#${occurrence}`;
  });
}

function mapActions(actions: readonly BillActionItem[], key: BillKey): readonly BillActionDraft[] {
  const keys = actionSourceKeys(actions);
  return actions.map((action, index): BillActionDraft => {
    const time = action.actionTime ?? null;
    if (time !== null && !isWallTime(time)) {
      throw new SourceDataError({
        source: 'congress.gov',
        entity: 'bill-action',
        key: billSourceId(key),
        problem: `action time "${time}" is not a valid clock time`,
      });
    }
    return {
      sequence: index + 1,
      actedOn: action.actionDate,
      actedAt: time === null ? null : easternWallTimeToInstant(action.actionDate, time),
      chamber: actionChamber(action),
      // Some Library of Congress actions have no text: kept (in source order, with their raw item)
      // under an empty description rather than an invented one.
      description: action.text ?? '',
      classification: actionClassification(action.type),
      sourceKey: keys[index] ?? String(index + 1),
      raw: action,
    };
  });
}

function mapVersions(
  versions: readonly BillTextVersion[],
  key: BillKey,
): { readonly drafts: readonly BillVersionDraft[]; readonly rejected: readonly RejectedUrl[] } {
  const rejected: RejectedUrl[] = [];
  const drafts = versions.map((version, index): BillVersionDraft => {
    // The package (and so text_url and the key) is read from every format URL; only checked links are stored.
    const gpoPackage = packageOfVersion(version, key);
    const links = version.formats.flatMap((format) => {
      const checked = checkOptionalUrl('bill_version.links.url', format.url);
      rejected.push(...checked.rejected);
      return checked.url === null ? [] : [checked.url];
    });
    return {
      sequence: index + 1,
      sourceKey: versionSourceKey(version, key),
      name: version.type,
      publishedOn: version.date === null ? null : easternCalendarDate(new Date(version.date)),
      links: links.map((url) => ({ media_type: mediaTypeForTextUrl(url), url })),
      textUrl: gpoPackage === undefined ? null : govInfoTextUrl(gpoPackage.packageId),
    };
  });
  const keys = drafts.map((draft) => draft.sourceKey);
  const duplicates = keys.filter((sourceKey, index) => keys.indexOf(sourceKey) !== index);
  if (duplicates.length > 0) {
    throw new SourceDataError({
      source: 'congress.gov',
      entity: 'bill-text',
      key: billSourceId(key),
      problem: `duplicate text version keys ${[...new Set(duplicates)].join(', ')}`,
    });
  }
  return { drafts, rejected };
}

function mapSponsorships(
  detail: BillDetail,
  cosponsors: readonly BillCosponsor[],
  context: HydrationContext,
): { readonly drafts: readonly SponsorshipDraft[]; readonly unresolvedCount: number } {
  const sponsors = detail.sponsors.filter((sponsor) => sponsor.state === context.stateCode);
  const trackedCosponsors = cosponsors.filter((cosponsor) => cosponsor.state === context.stateCode);
  const sponsorDrafts = sponsors.map(
    (sponsor): SponsorshipDraft => ({
      legislatorId: context.legislatorIds.get(sponsor.bioguideId) ?? null,
      sponsorName: sponsor.fullName,
      role: 'sponsor',
      isPrimary: true,
      chamber: null,
      sponsoredOn: detail.introducedDate,
      withdrawnOn: null,
      isOriginalCosponsor: null,
      sourceKey: sponsorshipSourceKey({ role: 'sponsor', bioguideId: sponsor.bioguideId }),
    }),
  );
  const cosponsorDrafts = trackedCosponsors.map(
    (cosponsor): SponsorshipDraft => ({
      legislatorId: context.legislatorIds.get(cosponsor.bioguideId) ?? null,
      sponsorName: cosponsor.fullName,
      role: 'cosponsor',
      isPrimary: false,
      chamber: null,
      sponsoredOn: cosponsor.sponsorshipDate,
      withdrawnOn: cosponsor.sponsorshipWithdrawnDate ?? null,
      isOriginalCosponsor: cosponsor.isOriginalCosponsor,
      sourceKey: sponsorshipSourceKey({
        role: 'cosponsor',
        bioguideId: cosponsor.bioguideId,
        sponsoredOn: cosponsor.sponsorshipDate,
      }),
    }),
  );
  // A repeated sponsor, or a cosponsor listed twice on one date, would collide on its key: keep the first.
  const drafts = [...sponsorDrafts, ...cosponsorDrafts].filter(
    (draft, index, all) => all.findIndex((other) => other.sourceKey === draft.sourceKey) === index,
  );
  return { drafts, unresolvedCount: drafts.filter((draft) => draft.legislatorId === null).length };
}

/**
 * Maps one hydration. `SourceDataError` when the detail names another bill, a text URL names another
 * bill, two versions share a key, or an action time is not a clock time.
 */
export function mapHydratedBill(
  bundle: HydrationBundle,
  context: HydrationContext,
): HydratedBillRecord {
  const { key } = bundle;
  const detail = bundle.detail.value;
  const detailKey = billKeyFromParts(detail.congress, detail.type, detail.number);
  if (detailKey === undefined || !isSameBill(detailKey, key)) {
    throw new SourceDataError({
      source: 'congress.gov',
      entity: 'bill',
      key: billSourceId(key),
      problem: `detail describes ${detail.congress}-${detail.type}-${detail.number}`,
    });
  }
  const sponsorships = mapSponsorships(detail, bundle.cosponsors, context);
  const { drafts: versions, rejected: rejectedLinks } = mapVersions(bundle.textVersions, key);
  const summaries = mapCrsSummaries(bundle.summaries, versions);
  // The detail's legislationUrl, else the page URL built from the key (always http(s)).
  const legislationUrl = checkOptionalUrl('bill.source_url', detail.legislationUrl);
  const actions = mapActions(bundle.actions, key);
  // The rule over the /actions list reproduces the detail's own latestAction (M2-18 U1); the
  // detail's value is kept only for a bill whose action list is empty.
  const latestAction = selectLatestAction(actions, LATEST_ACTION_TIE_BREAK_BY_SOURCE.congress_gov);
  return {
    bill: {
      ...billIdentityRow(key, context.sessionId),
      title: detail.title,
      policyArea: detail.policyArea?.name ?? null,
      introducedOn: detail.introducedDate,
      latestActionOn: latestAction?.actedOn ?? detail.latestAction?.actionDate ?? null,
      latestActionText: latestAction?.description ?? detail.latestAction?.text ?? null,
      sourceUrl: legislationUrl.url ?? billWebUrl(key),
      raw: detail,
      detailFetchedAt: new Date(bundle.detail.meta.fetchedAt),
      sourceUpdatedAt: new Date(detail.updateDateIncludingText),
    },
    sponsorships: sponsorships.drafts,
    actions,
    versions,
    crsSummaries: summaries.drafts,
    deferredSummaryCount: summaries.deferredCount,
    unresolvedCount: sponsorships.unresolvedCount,
    rejectedUrls: [...rejectedLinks, ...legislationUrl.rejected],
  };
}
