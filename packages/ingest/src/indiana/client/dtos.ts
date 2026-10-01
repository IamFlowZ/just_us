/**
 * Zod DTOs for the Open States v3 responses the Indiana ingest reads (design §3.2), derived from
 * responses recorded on 2026-09-27 (see ./fixtures). The API omits `null` fields
 * (`response_model_exclude_none`), so nullable fields are `.nullish()`. Every included collection we
 * request is required: an omitted array means the include was not honoured, and a set replacement
 * must never run on it. Objects are `.loose()` so upstream additions do not break parsing.
 */
import { z } from 'zod';
import { INDIANA_JURISDICTION_ID } from '../constants.js';
import { parseOpenStatesInstant } from './instants.js';

/** An Open States timestamp, normalised to a UTC ISO instant with millisecond precision. */
export const openStatesInstantSchema = z.string().transform((value, context) => {
  const parsed = parseOpenStatesInstant(value);
  if (!parsed.ok) {
    context.issues.push({ code: 'custom', message: parsed.error, input: value });
    return z.NEVER;
  }
  return parsed.value;
});

const UUID_PATTERN = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
/** `ocd-person/<uuid>`. */
export const OCD_PERSON_ID_PATTERN = new RegExp(`^ocd-person/${UUID_PATTERN}$`);
/** `ocd-bill/<uuid>`. */
export const OCD_BILL_ID_PATTERN = new RegExp(`^ocd-bill/${UUID_PATTERN}$`);
/** `ocd-vote/<uuid>`. */
export const OCD_VOTE_ID_PATTERN = new RegExp(`^ocd-vote/${UUID_PATTERN}$`);

/** One entry of a session's `downloads[]` (a bulk archive). */
export const openStatesDataExportSchema = z
  .object({
    created_at: z.string(),
    updated_at: z.string(),
    data_type: z.string(),
    url: z.url(),
  })
  .loose();

/** One of the jurisdiction's `legislative_sessions[]`. */
export const openStatesLegislativeSessionSchema = z
  .object({
    /** '2025', '2026', later '2027', '2027ss1'. */
    identifier: z.string().min(1),
    /** '2026 Regular Session'. */
    name: z.string().min(1),
    /** 'primary' | 'special' | ''. */
    classification: z.string(),
    /** 'YYYY-MM-DD' or ''. */
    start_date: z.string(),
    end_date: z.string(),
    downloads: z.array(openStatesDataExportSchema).nullish(),
  })
  .loose();
/** Parsed `legislative_sessions[]` entry. */
export type OpenStatesLegislativeSessionDto = z.output<typeof openStatesLegislativeSessionSchema>;

/** `GET /jurisdictions/{id}?include=legislative_sessions`. */
export const openStatesJurisdictionSchema = z
  .object({
    id: z.literal(INDIANA_JURISDICTION_ID),
    name: z.string(),
    /** Freshness signal, printed in the run report. */
    latest_bill_update: z.string(),
    latest_people_update: z.string(),
    legislative_sessions: z.array(openStatesLegislativeSessionSchema).min(1),
  })
  .loose();
/** Parsed jurisdiction response. */
export type OpenStatesJurisdictionDto = z.output<typeof openStatesJurisdictionSchema>;

const openStatesCurrentRoleSchema = z
  .object({
    title: z.string(),
    /** 'upper' | 'lower' | 'executive' | …, checked by the mapper. */
    org_classification: z.string(),
    district: z
      .union([z.string(), z.number().int()])
      .nullish()
      .transform((district) =>
        district === null || district === undefined ? null : String(district).trim(),
      ),
    division_id: z.string().nullish(),
  })
  .loose();

/** The compact person embedded in sponsorships and person votes. */
export const openStatesCompactPersonSchema = z
  .object({ id: z.string().regex(OCD_PERSON_ID_PATTERN), name: z.string(), party: z.string() })
  .loose();

const openStatesLinkSchema = z.object({ url: z.string(), note: z.string().nullish() }).loose();

/** One person from `GET /people` with `other_names`, `other_identifiers` and `links` included. */
export const openStatesPersonSchema = z
  .object({
    id: z.string().regex(OCD_PERSON_ID_PATTERN),
    name: z.string().min(1),
    party: z.string(),
    /** Absent for former members fetched by id (design F5). */
    current_role: openStatesCurrentRoleSchema.nullish(),
    given_name: z.string(),
    family_name: z.string(),
    image: z.string(),
    email: z.string(),
    updated_at: openStatesInstantSchema,
    openstates_url: z.string(),
    /** Required: the name resolver's aliases (S1, kept in `legislators.raw`). */
    other_names: z.array(z.object({ name: z.string(), note: z.string().nullish() }).loose()),
    other_identifiers: z.array(z.object({ identifier: z.string(), scheme: z.string() }).loose()),
    links: z.array(openStatesLinkSchema),
  })
  .loose();
/** Parsed person. */
export type OpenStatesPersonDto = z.output<typeof openStatesPersonSchema>;

const openStatesOrganizationRefSchema = z
  .object({ id: z.string(), name: z.string(), classification: z.string() })
  .loose();

/** One vote event of a bill (`include=votes`). */
export const openStatesVoteEventSchema = z
  .object({
    /** Regenerates when motion_text or start_date change: kept in raw only. */
    id: z.string().regex(OCD_VOTE_ID_PATTERN),
    /** '' for Indiana. */
    identifier: z.string(),
    /** 'HB 1065 - Niemeyer - 3rd Reading'. */
    motion_text: z.string().min(1),
    /** Always ['passage'] for Indiana. */
    motion_classification: z.array(z.string()).nullish(),
    /** '2026-02-24T11:35:46-05:00'. */
    start_date: z.string().min(10),
    /** 'pass' | 'fail'. */
    result: z.string(),
    /** classification 'lower' | 'upper'. */
    organization: openStatesOrganizationRefSchema,
    votes: z.array(
      z
        .object({
          id: z.string(),
          option: z.string(),
          voter_name: z.string().min(1),
          /** null when Open States could not resolve the name. */
          voter: openStatesCompactPersonSchema.nullish(),
        })
        .loose(),
    ),
    counts: z.array(
      z.object({ option: z.string(), value: z.number().int().nonnegative() }).loose(),
    ),
    /** [0].url is the roll-call PDF. */
    sources: z.array(openStatesLinkSchema),
  })
  .loose();
/** Parsed vote event. */
export type OpenStatesVoteEventDto = z.output<typeof openStatesVoteEventSchema>;

/** One bill from `GET /bills` with every include of `OPENSTATES_BILL_INCLUDES`. */
export const openStatesBillSchema = z
  .object({
    id: z.string().regex(OCD_BILL_ID_PATTERN),
    session: z.string(),
    /** 'HB 1001', 'SJR 2', 'HCR 1'. */
    identifier: z.string().min(1),
    title: z.string(),
    from_organization: openStatesOrganizationRefSchema,
    classification: z.array(z.string()),
    subject: z.array(z.string()),
    updated_at: openStatesInstantSchema,
    openstates_url: z.string(),
    abstracts: z.array(z.object({ abstract: z.string(), note: z.string().nullish() }).loose()),
    sources: z.array(openStatesLinkSchema),
    sponsorships: z.array(
      z
        .object({
          id: z.string(),
          name: z.string().min(1),
          entity_type: z.string(),
          primary: z.boolean(),
          classification: z.string(),
          person: openStatesCompactPersonSchema.nullish(),
        })
        .loose(),
    ),
    actions: z.array(
      z
        .object({
          id: z.string(),
          organization: openStatesOrganizationRefSchema,
          description: z.string(),
          date: z.string().min(10),
          classification: z.array(z.string()),
          order: z.number().int().nonnegative(),
        })
        .loose(),
    ),
    versions: z.array(
      z
        .object({
          id: z.string(),
          note: z.string(),
          date: z.string(),
          links: z.array(z.object({ url: z.string(), media_type: z.string() }).loose()),
        })
        .loose(),
    ),
    votes: z.array(openStatesVoteEventSchema),
  })
  .loose();
/** Parsed bill. */
export type OpenStatesBillDto = z.output<typeof openStatesBillSchema>;

/** The page envelope, parsed by `getJson`; items stay `unknown` and are parsed one by one. */
export const openStatesPageEnvelopeSchema = z.object({
  results: z.array(z.unknown()),
  pagination: z.object({
    per_page: z.number().int(),
    page: z.number().int(),
    max_page: z.number().int().nonnegative(),
    total_items: z.number().int().nonnegative(),
  }),
});
/** Parsed page envelope. */
export type OpenStatesPageEnvelope = z.output<typeof openStatesPageEnvelopeSchema>;
