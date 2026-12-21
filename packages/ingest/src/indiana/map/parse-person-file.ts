/**
 * M2-17: one openstates/people YAML file → a typed person, or a typed issue. Pure. Dates stay
 * strings: the YAML 1.2 core schema has no timestamp type, so `2012-11-07` is never a Date.
 */
import { formatSchemaIssues, summarizeSchemaIssues } from '@just-us/shared';
import { parse, YAMLError } from 'yaml';
import {
  type PeopleRepoFileRef,
  type PeopleRepoPerson,
  peopleRepoPersonSchema,
} from '../client/people-repo-dtos.js';

/** Why a person file could not be used. */
export const PERSON_FILE_ISSUE_KINDS = [
  'yaml-invalid',
  'schema-invalid',
  'source-id-mismatch',
] as const;
/** One of {@link PERSON_FILE_ISSUE_KINDS}. */
export type PersonFileIssueKind = (typeof PERSON_FILE_ISSUE_KINDS)[number];

/** The outcome of parsing one file. */
export type PersonFileParse =
  | { readonly kind: 'parsed'; readonly person: PeopleRepoPerson }
  | {
      readonly kind: 'issue';
      readonly issue: PersonFileIssueKind;
      readonly fileName: string;
      /** Schema issue summary, YAML error message, or the two ids; never the file body. */
      readonly detail: string;
    };

/**
 * Alias resolutions `yaml` allows before refusing the document. Real person files use no anchors at
 * all, so a small cap costs nothing and bounds an alias bomb (exponential expansion) well before it
 * can exhaust memory; the package's default (100) is sized for general documents.
 */
export const PERSON_FILE_MAX_ALIAS_COUNT = 10 as const;

/**
 * YAML 1.2 core schema, duplicate keys refused, aliases capped, and no pretty errors: a pretty error
 * quotes the offending source lines, and a detail must never carry the file body.
 */
const YAML_PARSE_OPTIONS = {
  version: '1.2',
  schema: 'core',
  uniqueKeys: true,
  prettyErrors: false,
  maxAliasCount: PERSON_FILE_MAX_ALIAS_COUNT,
} as const;

/** A parse failure as a one-line detail: the error code and message, never the input text. */
function describeYamlFailure(error: unknown): string {
  if (error instanceof YAMLError) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/**
 * `yaml.parse(text, { version: '1.2', schema: 'core', uniqueKeys: true })` (dates stay strings), then
 * peopleRepoPersonSchema, then `person.id === ref.personIdFromFileName`, else 'source-id-mismatch'.
 */
export function parsePersonFile(ref: PeopleRepoFileRef, text: string): PersonFileParse {
  const issue = (kind: PersonFileIssueKind, detail: string): PersonFileParse => ({
    kind: 'issue',
    issue: kind,
    fileName: ref.fileName,
    detail,
  });
  let document: unknown;
  try {
    document = parse(text, YAML_PARSE_OPTIONS);
  } catch (error) {
    // Any throw from `parse` is about this file's text, not our code: `yaml` reports an alias bomb
    // as a plain ReferenceError ('Excessive alias count'), not a YAMLError. One bad file stays a
    // typed per-file outcome; it must not crash the run.
    return issue('yaml-invalid', describeYamlFailure(error));
  }
  const person = peopleRepoPersonSchema.safeParse(document);
  if (!person.success) {
    return issue('schema-invalid', formatSchemaIssues(summarizeSchemaIssues(person.error)));
  }
  if (person.data.id !== ref.personIdFromFileName) {
    return issue(
      'source-id-mismatch',
      `the file declares ${person.data.id}; its name says ${ref.personIdFromFileName}`,
    );
  }
  return { kind: 'parsed', person: person.data };
}
