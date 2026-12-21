/**
 * M2-17: a person from openstates/people → their Indiana General Assembly roles, as published. Pure.
 * Other roles (mayor, secretary of state, governor, other states) are skipped and counted.
 */
import type { Chamber } from '@just-us/db';
import type { PeopleRepoPerson } from '../client/people-repo-dtos.js';
import { INDIANA_JURISDICTION_ID } from '../constants.js';
import { formatIndianaStateDistrictCode, parseIndianaDistrictNumber } from './district-code.js';

/** Open States role types of the General Assembly. */
export const CHAMBER_BY_PEOPLE_ROLE_TYPE = {
  upper: 'senate',
  lower: 'house',
} as const satisfies Readonly<Record<string, Chamber>>;
type LegislativeRoleType = keyof typeof CHAMBER_BY_PEOPLE_ROLE_TYPE;

/** One Indiana General Assembly role as published. Dates are taken verbatim (end_date as an inclusive last day). */
export interface PublishedRole {
  readonly chamber: Chamber;
  /** 'IN-SD-41', via parseIndianaDistrictNumber + formatIndianaStateDistrictCode. */
  readonly districtCode: string;
  readonly startOn: string | null;
  readonly endOn: string | null;
}

/** A legislative role we cannot interpret. */
export type PublishedRoleIssue =
  | {
      readonly kind: 'district-invalid';
      readonly roleType: string;
      readonly district: string | null;
      readonly reason: string;
    }
  | {
      readonly kind: 'start-after-end';
      readonly districtCode: string;
      readonly startOn: string;
      readonly endOn: string;
    };

/** What one person's roles map to. */
export interface PublishedRoleMapping {
  readonly roles: readonly PublishedRole[];
  /** Roles of another type or jurisdiction (mayor, secretary of state, …): skipped silently, counted. */
  readonly ignoredRoles: number;
  readonly issues: readonly PublishedRoleIssue[];
}

function isLegislativeRoleType(type: string): type is LegislativeRoleType {
  return Object.hasOwn(CHAMBER_BY_PEOPLE_ROLE_TYPE, type);
}

type RoleOutcome =
  | { readonly kind: 'role'; readonly role: PublishedRole }
  | { readonly kind: 'ignored' }
  | { readonly kind: 'issue'; readonly issue: PublishedRoleIssue };

function mapRole(role: PeopleRepoPerson['roles'][number]): RoleOutcome {
  if (role.jurisdiction !== INDIANA_JURISDICTION_ID || !isLegislativeRoleType(role.type)) {
    return { kind: 'ignored' };
  }
  const chamber = CHAMBER_BY_PEOPLE_ROLE_TYPE[role.type];
  if (role.district === undefined) {
    return {
      kind: 'issue',
      issue: {
        kind: 'district-invalid',
        roleType: role.type,
        district: null,
        reason: 'no district',
      },
    };
  }
  const districtNumber = parseIndianaDistrictNumber(role.district, chamber);
  if (!districtNumber.ok) {
    return {
      kind: 'issue',
      issue: {
        kind: 'district-invalid',
        roleType: role.type,
        district: role.district,
        reason: districtNumber.error,
      },
    };
  }
  const districtCode = formatIndianaStateDistrictCode(chamber, districtNumber.value);
  const startOn = role.start_date ?? null;
  const endOn = role.end_date ?? null;
  if (startOn !== null && endOn !== null && startOn > endOn) {
    return { kind: 'issue', issue: { kind: 'start-after-end', districtCode, startOn, endOn } };
  }
  return { kind: 'role', role: { chamber, districtCode, startOn, endOn } };
}

/** Pure: the person's Indiana legislative roles in file order, the ignored count, and the issues. */
export function mapPublishedRoles(person: PeopleRepoPerson): PublishedRoleMapping {
  const outcomes = person.roles.map(mapRole);
  return {
    roles: outcomes.flatMap((outcome) => (outcome.kind === 'role' ? [outcome.role] : [])),
    ignoredRoles: outcomes.filter((outcome) => outcome.kind === 'ignored').length,
    issues: outcomes.flatMap((outcome) => (outcome.kind === 'issue' ? [outcome.issue] : [])),
  };
}
