/**
 * `house-vote` list pages and member votes, derived from the recorded fixtures (2026-09-27). The
 * list's container key is `houseRollCallVotes` and its order is undocumented (recorded: unordered).
 */
import { z } from 'zod';
import { bioguideIdSchema, paginationSchema } from './common.js';

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Accepts the markdown's `bioguideId` spelling by copying it to the live `bioguideID`. */
function copyBioguideIdToBioguideID(value: unknown): unknown {
  if (isRecord(value) && value['bioguideID'] === undefined && value['bioguideId'] !== undefined) {
    return { ...value, bioguideID: value['bioguideId'] };
  }
  return value;
}

/** One member's vote. */
export const houseVoteMemberResultSchema = z.preprocess(
  copyBioguideIdToBioguideID,
  z
    .object({
      bioguideID: bioguideIdSchema,
      firstName: z.string().nullish(),
      lastName: z.string(),
      /** 'Yea' | 'Aye' | 'Nay' | 'No' | 'Present' | 'Not Voting' | a Speaker candidate's name */
      voteCast: z.string().min(1),
      voteParty: z.string().nullish(),
      voteState: z.string().length(2),
    })
    .loose(),
);

const houseVoteCommonShape = {
  congress: z.number().int(),
  sessionNumber: z.number().int(),
  rollCallNumber: z.number().int().positive(),
  /** Eastern offsets ('2026-03-25T15:22:00-04:00'). */
  startDate: z.iso.datetime({ offset: true }),
  updateDate: z.iso.datetime({ offset: true }),
  result: z.string().nullish(),
  voteType: z.string().nullish(),
  legislationType: z.string().nullish(),
  legislationNumber: z.string().nullish(),
  legislationUrl: z.string().nullish(),
  amendmentType: z.string().nullish(),
  amendmentNumber: z.string().nullish(),
  /** The public Clerk XML of the same roll call. */
  sourceDataURL: z.url().nullish(),
};

/** One roll call on a list page. */
export const houseVoteListItemSchema = z.object(houseVoteCommonShape).loose();

/** `/house-vote/{c}/{s}`. */
export const houseVoteListPageSchema = z
  .object({ houseRollCallVotes: z.array(houseVoteListItemSchema), pagination: paginationSchema })
  .loose();

/** `/house-vote/{c}/{s}/{n}/members`: every member, unpaged. */
export const houseVoteMemberVotesSchema = z
  .object({
    houseRollCallVoteMemberVotes: z
      .object({
        ...houseVoteCommonShape,
        voteQuestion: z.string().min(1),
        results: z.array(houseVoteMemberResultSchema).min(1),
      })
      .loose(),
  })
  .loose();

/** A list page. */
export type HouseVoteListPage = z.output<typeof houseVoteListPageSchema>;
/** One list item. */
export type HouseVoteListItem = z.output<typeof houseVoteListItemSchema>;
/** A roll call's member votes. */
export type HouseVoteMemberVotes = z.output<
  typeof houseVoteMemberVotesSchema
>['houseRollCallVoteMemberVotes'];
/** One member's vote. */
export type HouseVoteMemberResult = z.output<typeof houseVoteMemberResultSchema>;
