/** Schema pieces shared by the Congress.gov DTOs. */
import { z } from 'zod';

/** `bioguideId`: the only member id Congress.gov exposes ('B001299'). */
export const BIOGUIDE_ID_PATTERN = /^[A-Z]\d{6}$/;

/** A bioguide id. */
export const bioguideIdSchema = z.string().regex(BIOGUIDE_ID_PATTERN);

/** `pagination` of a list page; `next` is ignored (we page locally). */
export const paginationSchema = z
  .object({
    count: z.number().int().nonnegative(),
    countIncludingWithdrawnCosponsors: z.number().int().nonnegative().nullish(),
  })
  .loose();

/** `{ count, url }` sub-resource containers on a bill detail; omitted when empty. */
export const countContainerSchema = z
  .object({
    count: z.number().int().nonnegative(),
    countIncludingWithdrawnCosponsors: z.number().int().nonnegative().nullish(),
  })
  .loose();
