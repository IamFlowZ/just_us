/**
 * Pure: the bill query rows → frozen BillPageView[], in B1's order. Parses the stored jsonb at the
 * boundary (sponsor, cosponsors, links, crs structured; the federal sponsor only once the bill's detail
 * is fetched), narrows roles, converts instants to ISO,
 * and orders official-summary candidates best-first.
 */
import type {
  BillActionView,
  BillPageView,
  BillRollCallView,
  BillSponsorshipView,
  BillVersionView,
  OfficialSummaryCandidate,
} from './bill-page-view.js';
import { parseBillVersionLinks } from './bill-version-links.js';
import { deepFreeze } from './deep-freeze.js';
import { parseFederalCosponsorCount, parseFederalSponsor } from './federal-bill-sponsor.js';
import { assertChildrenBelongToRoots, groupRowsBy } from './group-rows.js';
import {
  compareOfficialSummaryCandidates,
  parseCrsActionDate,
} from './official-summary-candidates.js';
import type {
  BillActionRow,
  BillPageRows,
  BillRollCallRow,
  BillRootRow,
  BillSponsorshipRow,
  BillSummaryRow,
  BillVersionRow,
} from './query-bill-page-rows.js';
import { parseNullableReaderUrl } from './reader-url.js';
import { parseSponsorshipRole } from './sponsorship-roles.js';
import { toIsoInstant, toNullableIsoInstant } from './view-primitives.js';

function toActionView(row: BillActionRow): BillActionView {
  return {
    sequence: row.sequence,
    actedOn: row.actedOn,
    actedAt: toNullableIsoInstant(row.actedAt),
    chamber: row.chamber,
    description: row.description,
    classification: [...row.classification],
  };
}

function toVersionView(billSlug: string, row: BillVersionRow): BillVersionView {
  return {
    sourceKey: row.sourceKey,
    sequence: row.sequence,
    name: row.name,
    publishedOn: row.publishedOn,
    links: parseBillVersionLinks(row.links, `${billSlug} ${row.sourceKey}`),
  };
}

function toSponsorshipView(billSlug: string, row: BillSponsorshipRow): BillSponsorshipView {
  const role = parseSponsorshipRole(row.role, {
    table: 'sponsorships',
    naturalKey: `${billSlug} ${row.sourceKey}`,
    column: 'role',
  });
  // B5 left-joins legislators: either every legislator column is set or (unresolved) none is.
  const legislator =
    row.legislatorSlug === null || row.legislatorDisplayName === null
      ? null
      : {
          slug: row.legislatorSlug,
          displayName: row.legislatorDisplayName,
          familyName: row.legislatorFamilyName,
          party: row.legislatorParty,
        };
  return {
    role,
    isPrimary: row.isPrimary,
    chamber: row.chamber,
    sponsorName: row.sponsorName,
    sponsoredOn: row.sponsoredOn,
    withdrawnOn: row.withdrawnOn,
    isOriginalCosponsor: row.isOriginalCosponsor,
    legislator,
  };
}

function toRollCallView(row: BillRollCallRow): BillRollCallView {
  return {
    voteRouteKey: {
      level: row.level,
      chamber: row.chamber,
      sessionIdentifier: row.sessionIdentifier,
      congressSession: row.congressSession,
      rollCallNumber: row.rollCallNumber,
      sourceId: row.sourceId,
    },
    votedOn: row.votedOn,
    votedAt: toNullableIsoInstant(row.votedAt),
    question: row.question,
    amendmentNumber: row.amendmentNumber,
    description: row.description,
    result: row.result,
    passed: row.passed,
    yesCount: row.yesCount,
    noCount: row.noCount,
    presentCount: row.presentCount,
    notVotingCount: row.notVotingCount,
  };
}

function toSummaryCandidate(billSlug: string, row: BillSummaryRow): OfficialSummaryCandidate {
  return {
    generator: row.generator,
    model: row.model,
    promptVersion: row.promptVersion,
    isCurrent: row.isCurrent,
    headline: row.headline,
    bodyMarkdown: row.bodyMarkdown,
    versionSourceKey: row.versionSourceKey,
    versionName: row.versionName,
    versionSequence: row.versionSequence,
    crsActionDate:
      row.generator === 'crs'
        ? parseCrsActionDate(row.crsStructured, `${billSlug} ${row.versionSourceKey}`)
        : null,
    generatedAt: toIsoInstant(row.generatedAt),
  };
}

function toBillPageView(root: BillRootRow, children: BillChildren): BillPageView {
  // A federal bill's raw holds the detail payload only once fetched; before that it is the listing,
  // so the sponsor is unknown (not invalid). A fetched bill whose raw breaks the schema still throws.
  const readsFederalDetail = root.level === 'federal' && root.detailFetched;
  return {
    routeKey: {
      level: root.level,
      sessionIdentifier: root.sessionIdentifier,
      billType: root.billType,
      number: root.number,
    },
    slug: root.slug,
    identifier: root.identifier,
    chamberOfOrigin: root.chamber,
    sessionName: root.sessionName,
    title: root.title,
    officialTitle: root.officialTitle,
    introducedOn: root.introducedOn,
    latestAction:
      root.latestActionOn === null || root.latestActionText === null
        ? null
        : { actedOn: root.latestActionOn, description: root.latestActionText },
    officialPageUrl: parseNullableReaderUrl(root.sourceUrl, {
      table: 'bills',
      naturalKey: root.slug,
      column: 'source_url',
    }),
    detailPending: !root.detailFetched,
    federalSponsor: readsFederalDetail
      ? parseFederalSponsor(root.rawSponsor, {
          billSlug: root.slug,
          billChamber: root.chamber,
          legislatorSlug: root.federalSponsorSlug,
        })
      : null,
    federalCosponsorCount: readsFederalDetail
      ? parseFederalCosponsorCount(root.rawCosponsors, root.slug)
      : null,
    sponsorships: children.sponsorships.map((row) => toSponsorshipView(root.slug, row)),
    actions: children.actions.map(toActionView),
    versions: children.versions.map((row) => toVersionView(root.slug, row)),
    rollCalls: children.rollCalls.map(toRollCallView),
    officialSummaryCandidates: children.summaries
      .map((row) => toSummaryCandidate(root.slug, row))
      .toSorted(compareOfficialSummaryCandidates),
  };
}

interface BillChildren {
  readonly actions: readonly BillActionRow[];
  readonly versions: readonly BillVersionRow[];
  readonly summaries: readonly BillSummaryRow[];
  readonly sponsorships: readonly BillSponsorshipRow[];
  readonly rollCalls: readonly BillRollCallRow[];
}

/** BillPageRows → views, one per B1 row, in B1 order. Throws WebStoredDataInvalidError on drift. */
export function assembleBillPageViews(rows: BillPageRows): readonly BillPageView[] {
  const rootIds = new Set(rows.bills.map((root) => root.id));
  const actions = groupRowsBy(rows.actions, (row) => row.billId);
  const versions = groupRowsBy(rows.versions, (row) => row.billId);
  const summaryRows = groupRowsBy(rows.summaries, (row) => row.billId);
  const sponsorshipRows = groupRowsBy(rows.sponsorships, (row) => row.billId);
  const rollCalls = groupRowsBy(rows.rollCalls, (row) => row.billId);
  assertChildrenBelongToRoots(actions, rootIds, 'bill action');
  assertChildrenBelongToRoots(versions, rootIds, 'bill version');
  assertChildrenBelongToRoots(summaryRows, rootIds, 'summary');
  assertChildrenBelongToRoots(sponsorshipRows, rootIds, 'sponsorship');
  assertChildrenBelongToRoots(rollCalls, rootIds, 'roll call');
  return deepFreeze(
    rows.bills.map((root) =>
      toBillPageView(root, {
        actions: actions.get(root.id) ?? [],
        versions: versions.get(root.id) ?? [],
        summaries: summaryRows.get(root.id) ?? [],
        sponsorships: sponsorshipRows.get(root.id) ?? [],
        rollCalls: rollCalls.get(root.id) ?? [],
      }),
    ),
  );
}
