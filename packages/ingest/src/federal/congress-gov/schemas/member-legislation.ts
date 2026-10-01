/**
 * Per-member sponsored/cosponsored legislation pages. Items are lenient (amendments share the
 * lists: `type` null, `amendmentNumber` set, no `number` or `title`), so the mapper classifies them.
 * In a cosponsored list `introducedDate` is the member's cosponsorship date, not the bill's
 * introduction date (verified 2026-09-27: Baird on H.R. 5469 shows 2026-09-24; introduced 2025-09-18).
 */
import { z } from 'zod';
import { paginationSchema } from './common.js';

/** One sponsored or cosponsored listing. */
export const memberLegislationItemSchema = z
  .object({
    congress: z.number().int(),
    type: z.string().nullish(),
    number: z.string().nullish(),
    amendmentNumber: z.string().nullish(),
    /** Live name; the markdown's `latestTitle` is stale. */
    title: z.string().nullish(),
    introducedDate: z.iso.date().nullish(),
    latestAction: z
      .object({ actionDate: z.iso.date().nullish(), text: z.string().nullish() })
      .loose()
      .nullish(),
    policyArea: z.object({ name: z.string().nullable() }).loose().nullish(),
    url: z.string().nullish(),
  })
  .loose();

/** `/member/{id}/sponsored-legislation`. */
export const sponsoredLegislationPageSchema = z
  .object({
    sponsoredLegislation: z.array(memberLegislationItemSchema),
    pagination: paginationSchema,
  })
  .loose();

/** `/member/{id}/cosponsored-legislation`. */
export const cosponsoredLegislationPageSchema = z
  .object({
    cosponsoredLegislation: z.array(memberLegislationItemSchema),
    pagination: paginationSchema,
  })
  .loose();

/** One listing. */
export type MemberLegislationItem = z.output<typeof memberLegislationItemSchema>;
