/** Member list and member detail DTOs, derived from the recorded fixtures (2026-09-27). */
import { z } from 'zod';
import { bioguideIdSchema, paginationSchema } from './common.js';

export { BIOGUIDE_ID_PATTERN } from './common.js';

/** `/member/congress/{c}/{state}?currentMember=true`. `state` is the full name ('Indiana'). */
export const memberListPageSchema = z
  .object({
    members: z.array(
      z
        .object({
          bioguideId: bioguideIdSchema,
          name: z.string(),
          partyName: z.string().nullish(),
          state: z.string(),
          /** Absent for senators. */
          district: z.number().int().nullish(),
          updateDate: z.iso.datetime(),
        })
        .loose(),
    ),
    pagination: paginationSchema,
  })
  .loose();

/** One entry of `partyHistory` (live field; the markdown documents a stale `party`). */
export const partyHistoryEntrySchema = z
  .object({
    partyName: z.string(),
    partyAbbreviation: z.string().nullish(),
    startYear: z.number().int(),
    endYear: z.number().int().nullish(),
  })
  .loose();

/** One congress of a member's service; years only. `district` is House-only (0 = at-large). */
export const memberTermSchema = z
  .object({
    chamber: z.string(),
    congress: z.number().int(),
    stateCode: z.string().length(2),
    district: z.number().int().nullish(),
    startYear: z.number().int(),
    endYear: z.number().int().nullish(),
    memberType: z.string(),
  })
  .loose();

/** `/member/{bioguideId}`. */
export const memberDetailSchema = z
  .object({
    member: z
      .object({
        bioguideId: bioguideIdSchema,
        currentMember: z.boolean(),
        /** 'Jim Banks' */
        directOrderName: z.string().min(1),
        firstName: z.string().nullish(),
        lastName: z.string().nullish(),
        /** Live name; the markdown's `officialUrl` is stale. */
        officialWebsiteUrl: z.url().nullish(),
        depiction: z
          .object({ imageUrl: z.url(), attribution: z.string().nullish() })
          .loose()
          .nullish(),
        partyHistory: z.array(partyHistoryEntrySchema).default([]),
        terms: z.array(memberTermSchema),
        updateDate: z.iso.datetime(),
      })
      .loose(),
  })
  .loose();

/** One member on the state list. */
export type MemberListItem = z.output<typeof memberListPageSchema>['members'][number];
/** The state list page. */
export type MemberListPage = z.output<typeof memberListPageSchema>;
/** The member detail. */
export type MemberDetail = z.output<typeof memberDetailSchema>['member'];
/** One term of a member detail. */
export type MemberTerm = z.output<typeof memberTermSchema>;
/** One party-history entry. */
export type PartyHistoryEntry = z.output<typeof partyHistoryEntrySchema>;
