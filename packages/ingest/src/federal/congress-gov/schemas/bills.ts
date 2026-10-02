/** Bill feed, bill detail and sub-resource DTOs, derived from the recorded fixtures (2026-09-27). */
import { z } from 'zod';
import { bioguideIdSchema, countContainerSchema, paginationSchema } from './common.js';

/** A sponsor or cosponsor on a bill. */
export const billPersonSchema = z
  .object({
    bioguideId: bioguideIdSchema,
    fullName: z.string(),
    state: z.string().length(2),
    party: z.string().nullish(),
    firstName: z.string().nullish(),
    lastName: z.string().nullish(),
  })
  .loose();

/** `/bill/{c}?fromDateTime…&sort=updateDate+desc`: update dates are date-only at list level. */
export const billListPageSchema = z
  .object({
    bills: z.array(
      z
        .object({
          congress: z.number().int(),
          type: z.string(),
          number: z.string(),
          updateDate: z.iso.date(),
          updateDateIncludingText: z.iso.date(),
        })
        .loose(),
    ),
    pagination: paginationSchema,
  })
  .loose();

/** `/bill/{c}/{type}/{number}`: detail-level update dates are full timestamps. */
export const billDetailSchema = z
  .object({
    bill: z
      .object({
        congress: z.number().int(),
        type: z.string(),
        number: z.string(),
        title: z.string().min(1),
        introducedDate: z.iso.date(),
        policyArea: z.object({ name: z.string().nullable() }).loose().nullish(),
        latestAction: z.object({ actionDate: z.iso.date(), text: z.string() }).loose().nullish(),
        legislationUrl: z.url().nullish(),
        sponsors: z.array(billPersonSchema).default([]),
        /** Omitted entirely when there are none. */
        cosponsors: countContainerSchema.nullish(),
        actions: countContainerSchema.nullish(),
        textVersions: countContainerSchema.nullish(),
        summaries: countContainerSchema.nullish(),
        updateDate: z.iso.datetime(),
        updateDateIncludingText: z.iso.datetime(),
      })
      .loose(),
  })
  .loose();

/** One cosponsor; withdrawn ones stay listed with `sponsorshipWithdrawnDate`. */
export const billCosponsorSchema = billPersonSchema.extend({
  sponsorshipDate: z.iso.date(),
  sponsorshipWithdrawnDate: z.iso.date().nullish(),
  isOriginalCosponsor: z.boolean(),
});

/**
 * One action. Senate actions carry `sourceSystem: { name: 'Senate' }` without a code. `text` is
 * absent on some Library of Congress actions (seen live in the M1-08 backfill: S. 3359's 'Intro-S',
 * listed beside its '10000' "Introduced in Senate").
 */
export const billActionItemSchema = z
  .object({
    actionDate: z.iso.date(),
    actionTime: z
      .string()
      .regex(/^\d{2}:\d{2}(:\d{2})?$/)
      .nullish(),
    text: z.string().nullish(),
    type: z.string().nullish(),
    actionCode: z.string().nullish(),
    sourceSystem: z
      .object({ code: z.union([z.number(), z.string()]).nullish(), name: z.string().nullish() })
      .loose()
      .nullish(),
  })
  .loose();

/** One text version; `date` is null on some enrolled bills. */
export const billTextVersionSchema = z
  .object({
    /** 'Introduced in House' */
    type: z.string().min(1),
    date: z.iso.datetime({ offset: true }).nullable(),
    formats: z.array(z.object({ type: z.string(), url: z.url() }).loose()),
  })
  .loose();

/** One CRS summary; `text` is HTML that "may not be valid". */
export const billSummaryItemSchema = z
  .object({
    versionCode: z.string(),
    actionDate: z.iso.date(),
    actionDesc: z.string(),
    updateDate: z.iso.datetime(),
    text: z.string().min(1),
  })
  .loose();

/** `/cosponsors` page; `pagination.countIncludingWithdrawnCosponsors` counts withdrawn ones too. */
export const billCosponsorsPageSchema = z
  .object({ cosponsors: z.array(billCosponsorSchema), pagination: paginationSchema })
  .loose();
/** `/actions` page. */
export const billActionsPageSchema = z
  .object({ actions: z.array(billActionItemSchema), pagination: paginationSchema })
  .loose();
/** `/text` page. */
export const billTextVersionsPageSchema = z
  .object({ textVersions: z.array(billTextVersionSchema), pagination: paginationSchema })
  .loose();
/** `/summaries` page. */
export const billSummariesPageSchema = z
  .object({ summaries: z.array(billSummaryItemSchema), pagination: paginationSchema })
  .loose();

/** One feed item. */
export type BillListItem = z.output<typeof billListPageSchema>['bills'][number];
/** A bill detail. */
export type BillDetail = z.output<typeof billDetailSchema>['bill'];
/** A sponsor on a bill detail. */
export type BillSponsor = z.output<typeof billPersonSchema>;
/** One cosponsor. */
export type BillCosponsor = z.output<typeof billCosponsorSchema>;
/** One action. */
export type BillActionItem = z.output<typeof billActionItemSchema>;
/** One text version. */
export type BillTextVersion = z.output<typeof billTextVersionSchema>;
/** One CRS summary. */
export type BillSummaryItem = z.output<typeof billSummaryItemSchema>;
