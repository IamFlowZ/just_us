/**
 * Pure: the legislator query rows → frozen LegislatorPageView[], in L1's slug order. Narrows roles
 * (throwing on an unknown one) and derives each sponsored bill's activity date and basis.
 */

import { deepFreeze } from './deep-freeze.js';
import { assertChildrenBelongToRoots, groupRowsBy } from './group-rows.js';
import {
  ACTIVITY_BASES,
  type ActivityBasis,
  type LegislatorPageView,
  type LegislatorTermView,
  type RecentVoteView,
  type SponsoredBillView,
  type SponsorshipRoleView,
} from './legislator-page-view.js';
import type {
  LegislatorPageRows,
  LegislatorSponsorshipRow,
  LegislatorTermRow,
  LegislatorVoteRow,
} from './query-legislator-page-rows.js';
import type { BillReference } from './route-keys.js';
import {
  parseSponsorshipRole,
  SPONSORSHIP_ROLES,
  type SponsorshipRole,
} from './sponsorship-roles.js';
import type { IsoDate } from './view-primitives.js';

/** sponsored_on, else introduced_on, with which one it was. */
export function deriveSponsorshipActivity(row: {
  readonly sponsoredOn: IsoDate | null;
  readonly introducedOn: IsoDate | null;
}): { readonly activityOn: IsoDate | null; readonly activityBasis: ActivityBasis | null } {
  if (row.sponsoredOn !== null) {
    return { activityOn: row.sponsoredOn, activityBasis: ACTIVITY_BASES.sponsored };
  }
  if (row.introducedOn !== null) {
    return { activityOn: row.introducedOn, activityBasis: ACTIVITY_BASES.introduced };
  }
  return { activityOn: null, activityBasis: null };
}

function toTermView(row: LegislatorTermRow): LegislatorTermView {
  return {
    chamber: row.chamber,
    party: row.party,
    startOn: row.startOn,
    endOn: row.endOn,
    district: { code: row.districtCode, name: row.districtName, number: row.districtNumber },
  };
}

function toSponsoredBillView(row: LegislatorSponsorshipRow): SponsoredBillView {
  return {
    billRouteKey: {
      level: row.billLevel,
      sessionIdentifier: row.billSessionIdentifier,
      billType: row.billType,
      number: row.billNumber,
    },
    billSlug: row.billSlug,
    billIdentifier: row.billIdentifier,
    billTitle: row.billTitle,
    sessionName: row.sessionName,
    ...deriveSponsorshipActivity(row),
  };
}

/** Groups one legislator's ranked rows by narrowed role, in SPONSORSHIP_ROLES order. */
function toSponsorshipRoleViews(
  legislatorSlug: string,
  rows: readonly LegislatorSponsorshipRow[],
): readonly SponsorshipRoleView[] {
  const byRole = groupRowsBy(
    rows,
    (row): SponsorshipRole =>
      parseSponsorshipRole(row.role, {
        table: 'sponsorships',
        naturalKey: `${row.billSlug} ${row.sourceKey} (legislator ${legislatorSlug})`,
        column: 'role',
      }),
  );
  return SPONSORSHIP_ROLES.flatMap((role): SponsorshipRoleView[] => {
    const roleRows = byRole.get(role);
    const [first] = roleRows ?? [];
    if (roleRows === undefined || first === undefined) {
      return [];
    }
    return [{ role, total: first.roleTotal, recent: roleRows.map(toSponsoredBillView) }];
  });
}

/** The bill a vote row mentions, or null for a vote on no bill. */
function toVoteBillReference(row: LegislatorVoteRow): BillReference | null {
  if (
    row.billSlug === null ||
    row.billLevel === null ||
    row.billSessionIdentifier === null ||
    row.billType === null ||
    row.billNumber === null ||
    row.billIdentifier === null ||
    row.billTitle === null
  ) {
    return null;
  }
  return {
    routeKey: {
      level: row.billLevel,
      sessionIdentifier: row.billSessionIdentifier,
      billType: row.billType,
      number: row.billNumber,
    },
    slug: row.billSlug,
    identifier: row.billIdentifier,
    title: row.billTitle,
  };
}

function toRecentVoteView(row: LegislatorVoteRow): RecentVoteView {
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
    chamber: row.chamber,
    question: row.question,
    description: row.description,
    result: row.result,
    passed: row.passed,
    option: row.option,
    rawOption: row.rawOption,
    bill: toVoteBillReference(row),
  };
}

/** LegislatorPageRows → views, one per L1 row, in L1 order. Throws on an unknown role. */
export function assembleLegislatorPageViews(
  rows: LegislatorPageRows,
): readonly LegislatorPageView[] {
  const rootIds = new Set(rows.legislators.map((root) => root.id));
  const termsByLegislator = groupRowsBy(rows.terms, (row) => row.legislatorId);
  const sponsorshipsByLegislator = groupRowsBy(rows.sponsorships, (row) => row.legislatorId);
  const votesByLegislator = groupRowsBy(rows.votes, (row) => row.legislatorId);
  assertChildrenBelongToRoots(termsByLegislator, rootIds, 'term');
  assertChildrenBelongToRoots(sponsorshipsByLegislator, rootIds, 'sponsorship');
  assertChildrenBelongToRoots(votesByLegislator, rootIds, 'vote position');
  return deepFreeze(
    rows.legislators.map((root): LegislatorPageView => {
      const voteRows = votesByLegislator.get(root.id) ?? [];
      return {
        slug: root.slug,
        displayName: root.displayName,
        familyName: root.familyName,
        level: root.level,
        party: root.party,
        websiteUrl: root.websiteUrl,
        terms: (termsByLegislator.get(root.id) ?? []).map(toTermView),
        sponsorships: toSponsorshipRoleViews(
          root.slug,
          sponsorshipsByLegislator.get(root.id) ?? [],
        ),
        voteTotal: voteRows[0]?.voteTotal ?? 0,
        recentVotes: voteRows.map(toRecentVoteView),
      };
    }),
  );
}
