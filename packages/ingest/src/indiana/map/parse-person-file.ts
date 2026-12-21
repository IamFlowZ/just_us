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
 * YAML 1.2 core schema, duplicate keys refused, and no pretty errors: a pretty error quotes the
 * offending source lines, and a detail must never carry the file body.
 */
const YAML_PARSE_OPTIONS = {
  version: '1.2',
  schema: 'core',
  uniqueKeys: true,
  prettyErrors: false,
} as const;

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
    if (error instanceof YAMLError) {
      return issue('yaml-invalid', `${error.code}: ${error.message}`);
    }
    throw error;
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
