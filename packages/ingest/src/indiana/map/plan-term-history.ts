/**
 * M2-17 §4.3: one legislator's live Indiana terms × their published roles → what each term should
 * become. Pure; nothing is written here.
 *
 * - Match: a stored open term matches the open roles of its seat; a closed one the roles of its seat
 *   that overlap it (a missing role start is −∞, a missing end +∞). One candidate = matched.
 * - Start: taken from the matched role ('confirmed' or 'redated', in either direction); a role
 *   without `start_date` leaves the stored start ('unpublished').
 * - End: a stored open term stays open and derived. A published end is taken only when it is not
 *   later than the stored end: our end of a closed term is an observation (the member left the
 *   roster) or the election rule, and at the pinned commit every later published end is the
 *   2026-12-16 curation date, which would overlap a successor seated on 2026-11-04.
 * - A role we cannot read, a role two terms claim, or resulting terms that overlap or run backwards
 *   make the whole legislator a conflict: nothing is written for them.
 */
import type { Chamber, TermDateSource } from '@just-us/db';
import type {
  PublishedRole,
  PublishedRoleIssue,
  PublishedRoleMapping,
} from './map-published-roles.js';

/** A live 'openstates:current_role' term as stored. */
export interface StoredIndianaTerm {
  readonly termId: string;
  readonly chamber: Chamber;
  readonly districtId: string;
  readonly districtCode: string;
  readonly party: string | null;
  readonly startOn: string;
  readonly endOn: string | null;
  readonly startSource: TermDateSource;
  readonly endSource: TermDateSource;
}

/** One Open States legislator and their live Indiana terms. */
export interface TermHistorySubject {
  readonly legislatorId: string;
  /** legislators.source_id, 'ocd-person/<uuid>'. */
  readonly personId: string;
  readonly slug: string;
  readonly isActive: boolean;
  readonly terms: readonly StoredIndianaTerm[];
}

/** What happened to a term's start. */
export const TERM_START_OUTCOMES = [
  'confirmed',
  'redated',
  'unpublished',
  'no-published-role',
  'ambiguous-role',
] as const;
/** One of {@link TERM_START_OUTCOMES}. */
export type TermStartOutcome = (typeof TERM_START_OUTCOMES)[number];

/** What happened to a term's end. */
export const TERM_END_OUTCOMES = [
  /** Stored term is open; nothing to publish. */
  'open',
  /** Role end ≤ stored end: taken. */
  'published',
  /** Role end > stored end: kept derived (2026-12-16 curation dates). */
  'later-than-observed',
  /** Matched role has no end_date (stored closed): kept. */
  'unpublished',
  'no-published-role',
  'ambiguous-role',
] as const;
/** One of {@link TERM_END_OUTCOMES}. */
export type TermEndOutcome = (typeof TERM_END_OUTCOMES)[number];

/** The row the term should be after the backfill (TermInsert-compatible for the upsert). */
export interface PlannedTermRow {
  readonly legislatorId: string;
  readonly districtId: string;
  readonly chamber: Chamber;
  readonly party: string | null;
  readonly startOn: string;
  readonly endOn: string | null;
  readonly startSource: TermDateSource;
  readonly endSource: TermDateSource;
}

/** How a planned term is written. */
export const PLANNED_TERM_WRITES = ['redate', 'update', 'none'] as const;
/** One of {@link PLANNED_TERM_WRITES}. */
export type PlannedTermWrite = (typeof PLANNED_TERM_WRITES)[number];

/** One stored term and what it becomes. */
export interface PlannedTerm {
  readonly stored: StoredIndianaTerm;
  readonly startOutcome: TermStartOutcome;
  readonly endOutcome: TermEndOutcome;
  /** For reporting only: the published end that was refused ('later-than-observed'). */
  readonly refusedEndOn: string | null;
  readonly next: PlannedTermRow;
  /** 'redate': stored row removed, `next` upserted. 'update': same key, managed columns change. 'none': no write. */
  readonly write: PlannedTermWrite;
}

/** Why nothing is written for a legislator. */
export const PERSON_PLAN_CONFLICTS = [
  'overlap',
  'start-after-end',
  'role-claimed-twice',
  'role-invalid',
] as const;
/** One of {@link PERSON_PLAN_CONFLICTS}. */
export type PersonPlanConflict = (typeof PERSON_PLAN_CONFLICTS)[number];

/** One legislator's plan. */
export type PersonTermPlan =
  | {
      readonly kind: 'planned';
      readonly subject: TermHistorySubject;
      readonly terms: readonly PlannedTerm[];
    }
  /** Nothing is written for this legislator; counted failed ('person-conflict'), warned with slug and detail. */
  | {
      readonly kind: 'conflict';
      readonly subject: TermHistorySubject;
      readonly conflict: PersonPlanConflict;
      readonly detail: string;
    };

/** The result of matching one stored term against the person's roles. */
type RoleMatch =
  | { readonly kind: 'matched'; readonly roleIndex: number; readonly role: PublishedRole }
  | { readonly kind: 'no-published-role' }
  | { readonly kind: 'ambiguous-role'; readonly candidates: number };

function describeRoleIssue(issue: PublishedRoleIssue): string {
  switch (issue.kind) {
    case 'district-invalid':
      return `${issue.roleType} role district ${issue.district ?? '(none)'}: ${issue.reason}`;
    case 'start-after-end':
      return `${issue.districtCode} role starts ${issue.startOn} after it ends ${issue.endOn}`;
  }
}

function describeTermSpan(row: {
  readonly districtCode: string;
  readonly startOn: string;
  readonly endOn: string | null;
}): string {
  return `${row.districtCode} ${row.startOn}..${row.endOn ?? 'open'}`;
}

/** Inclusive date ranges; null bounds are open. */
function rangesOverlap(
  left: { readonly startOn: string | null; readonly endOn: string | null },
  right: { readonly startOn: string | null; readonly endOn: string | null },
): boolean {
  const leftStartsBeforeRightEnds =
    left.startOn === null || right.endOn === null || left.startOn <= right.endOn;
  const rightStartsBeforeLeftEnds =
    right.startOn === null || left.endOn === null || right.startOn <= left.endOn;
  return leftStartsBeforeRightEnds && rightStartsBeforeLeftEnds;
}

function matchRole(stored: StoredIndianaTerm, roles: readonly PublishedRole[]): RoleMatch {
  const candidates = roles
    .map((role, roleIndex) => ({ role, roleIndex }))
    .filter(
      ({ role }) => role.chamber === stored.chamber && role.districtCode === stored.districtCode,
    )
    .filter(({ role }) =>
      stored.endOn === null ? role.endOn === null : rangesOverlap(role, stored),
    );
  const [only, ...others] = candidates;
  if (only === undefined) {
    return { kind: 'no-published-role' };
  }
  return others.length === 0
    ? { kind: 'matched', roleIndex: only.roleIndex, role: only.role }
    : { kind: 'ambiguous-role', candidates: candidates.length };
}

function storedRow(subject: TermHistorySubject, stored: StoredIndianaTerm): PlannedTermRow {
  return {
    legislatorId: subject.legislatorId,
    districtId: stored.districtId,
    chamber: stored.chamber,
    party: stored.party,
    startOn: stored.startOn,
    endOn: stored.endOn,
    startSource: stored.startSource,
    endSource: stored.endSource,
  };
}

function planStart(
  stored: StoredIndianaTerm,
  role: PublishedRole,
): Pick<PlannedTerm, 'startOutcome'> & Pick<PlannedTermRow, 'startOn' | 'startSource'> {
  if (role.startOn === null) {
    return {
      startOutcome: 'unpublished',
      startOn: stored.startOn,
      startSource: stored.startSource,
    };
  }
  return {
    startOutcome: role.startOn === stored.startOn ? 'confirmed' : 'redated',
    startOn: role.startOn,
    startSource: 'published',
  };
}

function planEnd(
  stored: StoredIndianaTerm,
  role: PublishedRole,
): Pick<PlannedTerm, 'endOutcome' | 'refusedEndOn'> & Pick<PlannedTermRow, 'endOn' | 'endSource'> {
  if (stored.endOn === null) {
    return { endOutcome: 'open', refusedEndOn: null, endOn: null, endSource: 'derived' };
  }
  if (role.endOn === null) {
    return {
      endOutcome: 'unpublished',
      refusedEndOn: null,
      endOn: stored.endOn,
      endSource: stored.endSource,
    };
  }
  if (role.endOn <= stored.endOn) {
    return {
      endOutcome: 'published',
      refusedEndOn: null,
      endOn: role.endOn,
      endSource: 'published',
    };
  }
  return {
    endOutcome: 'later-than-observed',
    refusedEndOn: role.endOn,
    endOn: stored.endOn,
    endSource: stored.endSource,
  };
}

function writeOf(stored: StoredIndianaTerm, next: PlannedTermRow): PlannedTermWrite {
  if (next.startOn !== stored.startOn) {
    return 'redate';
  }
  const changed =
    next.startSource !== stored.startSource ||
    next.endOn !== stored.endOn ||
    next.endSource !== stored.endSource;
  return changed ? 'update' : 'none';
}

function planTerm(
  subject: TermHistorySubject,
  stored: StoredIndianaTerm,
  match: RoleMatch,
): PlannedTerm {
  if (match.kind !== 'matched') {
    return {
      stored,
      startOutcome: match.kind,
      endOutcome: match.kind,
      refusedEndOn: null,
      next: storedRow(subject, stored),
      write: 'none',
    };
  }
  const start = planStart(stored, match.role);
  const end = planEnd(stored, match.role);
  const next: PlannedTermRow = {
    ...storedRow(subject, stored),
    startOn: start.startOn,
    startSource: start.startSource,
    endOn: end.endOn,
    endSource: end.endSource,
  };
  return {
    stored,
    startOutcome: start.startOutcome,
    endOutcome: end.endOutcome,
    refusedEndOn: end.refusedEndOn,
    next,
    write: writeOf(stored, next),
  };
}

function conflictOf(
  subject: TermHistorySubject,
  conflict: PersonPlanConflict,
  detail: string,
): PersonTermPlan {
  return { kind: 'conflict', subject, conflict, detail };
}

/** The first pair of planned terms whose resulting ranges overlap (inclusive), if any. */
function findOverlap(
  planned: readonly PlannedTerm[],
): readonly [PlannedTerm, PlannedTerm] | undefined {
  for (const [index, left] of planned.entries()) {
    const right = planned.slice(index + 1).find((other) => rangesOverlap(left.next, other.next));
    if (right !== undefined) {
      return [left, right];
    }
  }
  return undefined;
}

function spanOfPlanned(term: PlannedTerm): string {
  return describeTermSpan({ districtCode: term.stored.districtCode, ...term.next });
}

/** Pure. Rules in the module header (design §4.3). The input is never mutated. */
export function planPersonTermHistory(
  subject: TermHistorySubject,
  mapping: PublishedRoleMapping,
): PersonTermPlan {
  if (mapping.issues.length > 0) {
    return conflictOf(subject, 'role-invalid', mapping.issues.map(describeRoleIssue).join('; '));
  }
  const matches = subject.terms.map((stored) => ({
    stored,
    match: matchRole(stored, mapping.roles),
  }));
  const claimedRoleIndexes = matches.flatMap(({ match }) =>
    match.kind === 'matched' ? [match.roleIndex] : [],
  );
  const claimedTwice = claimedRoleIndexes.find(
    (roleIndex, position) => claimedRoleIndexes.indexOf(roleIndex) !== position,
  );
  if (claimedTwice !== undefined) {
    const claimants = matches
      .filter(({ match }) => match.kind === 'matched' && match.roleIndex === claimedTwice)
      .map(({ stored }) => describeTermSpan(stored));
    return conflictOf(
      subject,
      'role-claimed-twice',
      `one published role is matched by the stored terms ${claimants.join(' and ')}`,
    );
  }
  const planned = matches.map(({ stored, match }) => planTerm(subject, stored, match));
  const backwards = planned.find(
    (term) => term.next.endOn !== null && term.next.startOn > term.next.endOn,
  );
  if (backwards !== undefined) {
    return conflictOf(
      subject,
      'start-after-end',
      `the term would become ${spanOfPlanned(backwards)} (stored ${describeTermSpan(backwards.stored)})`,
    );
  }
  const overlap = findOverlap(planned);
  if (overlap !== undefined) {
    const [left, right] = overlap;
    return conflictOf(
      subject,
      'overlap',
      `the terms would become ${spanOfPlanned(left)} and ${spanOfPlanned(right)}, which overlap`,
    );
  }
  return { kind: 'planned', subject, terms: planned };
}
