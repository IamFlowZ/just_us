/**
 * M2-17: the openstates/people repository on GitHub, the hand-curated source behind Open States'
 * people data and the only published Indiana role history (docs/research/M2-17-term-history-backfill.md).
 * zod schemas for a contents-API directory listing and for one person YAML document, derived from
 * the files at {@link OPENSTATES_PEOPLE_DEFAULT_COMMIT}.
 */
import { z } from 'zod';
import { isIsoDate } from '../map/calendar-dates.js';

/** openstates/people, the hand-curated source behind Open States' people data. */
export const OPENSTATES_PEOPLE_REPOSITORY = { owner: 'openstates', name: 'people' } as const;
/** Default pinned commit: newest touching data/in as of 2026-12-21 ("IN: move re-elected Jeff Ellington …"). */
export const OPENSTATES_PEOPLE_DEFAULT_COMMIT = 'd69af5a338378c3c585347b4cb23568a51b30bc8';
/** A full commit SHA; short SHAs are refused so a run is reproducible. */
export const GIT_COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/;
/** What the URL builders accept: an abbreviated or full lowercase hex SHA (the CLI still requires 40). */
export const GIT_COMMIT_SHA_OR_ABBREVIATION_PATTERN = /^[0-9a-f]{7,40}$/;
/** The two Indiana directories: current members, and everyone Open States has moved out. */
export const INDIANA_PEOPLE_DIRECTORIES = ['data/in/legislature', 'data/in/retired'] as const;
/** One of {@link INDIANA_PEOPLE_DIRECTORIES}. */
export type IndianaPeopleDirectory = (typeof INDIANA_PEOPLE_DIRECTORIES)[number];
/** The contents API truncates a directory listing at this many entries. */
export const GITHUB_CONTENTS_LISTING_LIMIT = 1_000;
/** 'Mark-Genda-38ca634d-bbf0-42f3-bf01-4d6cdcb84bbd.yml' → the uuid. */
export const PERSON_FILE_NAME_PATTERN =
  /^.+-(?<uuid>[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.yml$/;
/** 'ocd-person/<uuid>', as in `legislators.source_id`. */
export const OPENSTATES_PERSON_ID_PATTERN =
  /^ocd-person\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** The extension of a person file. */
export const PERSON_FILE_EXTENSION = '.yml';

/** One entry of `GET /repos/{owner}/{repo}/contents/{path}?ref=…` (the fields we use). */
export const gitHubContentsEntrySchema = z
  .object({
    type: z.enum(['file', 'dir', 'symlink', 'submodule']),
    name: z.string().min(1),
    path: z.string().min(1),
  })
  .loose();
/** A directory listing: a JSON array of entries. */
export const gitHubContentsListingSchema = z.array(gitHubContentsEntrySchema);
/** One parsed listing entry. */
export type GitHubContentsEntry = z.output<typeof gitHubContentsEntrySchema>;

const isoDateSchema = z.string().refine(isIsoDate, { message: 'expected YYYY-MM-DD' });

/** One `roles[]` entry. Legislative roles carry a district; executive and municipal roles do not. */
export const peopleRepoRoleSchema = z
  .object({
    /** 'upper' | 'lower' | 'mayor' | 'secretary of state' | … */
    type: z.string().min(1),
    jurisdiction: z.string().min(1),
    district: z.string().min(1).optional(),
    start_date: isoDateSchema.optional(),
    end_date: isoDateSchema.optional(),
  })
  .loose();

/** One person file (the fields we use; the rest is kept by `.loose()`). */
export const peopleRepoPersonSchema = z
  .object({
    id: z.string().regex(OPENSTATES_PERSON_ID_PATTERN),
    name: z.string().min(1),
    roles: z.array(peopleRepoRoleSchema),
  })
  .loose();

/** One parsed role. */
export type PeopleRepoRole = z.output<typeof peopleRepoRoleSchema>;
/** One parsed person file. */
export type PeopleRepoPerson = z.output<typeof peopleRepoPersonSchema>;

/** One person file at a commit. The raw URL is built here, never taken from the listing. */
export interface PeopleRepoFileRef {
  readonly directory: IndianaPeopleDirectory;
  readonly fileName: string;
  /** 'ocd-person/<uuid>' from the file name. */
  readonly personIdFromFileName: string;
  readonly rawUrl: URL;
}

/** A listing entry we act on: a person file, or a `.yml` name without a person uuid. */
export type PeopleRepoListingEntry =
  | { readonly kind: 'person-file'; readonly ref: PeopleRepoFileRef }
  | {
      readonly kind: 'unrecognised';
      readonly directory: IndianaPeopleDirectory;
      readonly name: string;
    };
