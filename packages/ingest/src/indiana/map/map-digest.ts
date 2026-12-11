/**
 * The Legislative Services Agency digest of an Indiana bill (M2-11 design §3.3, §4.1): Open States
 * `abstracts[]` → one official-text draft for `summaries` (`generator = 'lsa'`), or a typed reason
 * why there is none. Pure. Official text is reproduced, never edited: only whitespace is collapsed.
 */
import { sha256Hex } from '@just-us/shared';
import { escapeMarkdownText } from '../../common/markdown-text.js';
import type { OpenStatesAbstractRecord } from '../records/bill-record.js';
import type { MappingIssue } from './mapping-issues.js';

/** `summaries.structured` of an `lsa` row. */
export interface IndianaDigestStructured {
  readonly source: 'openstates';
  readonly note: 'Digest';
}

/** Why a bill has no digest this run (counted, never stored). */
export const DIGEST_ABSENCE_REASONS = ['no-abstract', 'none-literal', 'blank'] as const;
/** One of {@link DIGEST_ABSENCE_REASONS}. */
export type DigestAbsenceReason = (typeof DIGEST_ABSENCE_REASONS)[number];

/** What the bill's abstracts say about its digest. */
export type IndianaDigestDraft =
  | {
      readonly kind: 'digest';
      /** The bill's short title, trimmed; else the digest's first sentence. */
      readonly headline: string;
      /** escapeMarkdownText(normalised digest). */
      readonly bodyMarkdown: string;
      readonly structured: IndianaDigestStructured;
      /** sha256 hex of `${DIGEST_HASH_PREFIX}\n${headline}\n${normalised digest}`. */
      readonly inputSha256: string;
    }
  | { readonly kind: 'absent'; readonly reason: DigestAbsenceReason }
  /** abstracts null, or two different digests: leave the stored digest as it is. */
  | { readonly kind: 'not-provided' };

/** The draft and the issues found while mapping it. */
export interface MappedDigest {
  readonly digest: IndianaDigestDraft;
  /** `detail` names notes and counts only, never digest text; the caller prefixes the bill. */
  readonly issues: readonly MappingIssue[];
}

/** Versioned so a future change to normalisation produces new rows deliberately, not by accident. */
export const DIGEST_HASH_PREFIX = 'lsa-digest/v1' as const;
/** The upstream placeholder for a null digest (research §3.2). */
export const DIGEST_NONE_LITERAL = 'None' as const;
/** The `note` Open States gives Indiana's digest abstract. */
export const DIGEST_NOTE = 'Digest' as const;

/**
 * ECMAScript's `\s` set spelled out, in escapes that JavaScript regular expressions and Postgres
 * AREs read the same way, so QA's SQL (`qa/sections/digests.ts`) collapses exactly what the mapper
 * collapses. Postgres's own `\s` misses U+00A0 and the other Unicode spaces.
 */
export const DIGEST_WHITESPACE_CLASS =
  '[\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]';
const WHITESPACE_RUN = new RegExp(`${DIGEST_WHITESPACE_CLASS}+`, 'g');
const SENTENCE_BOUNDARY = '. ';
const NOT_PROVIDED: IndianaDigestDraft = { kind: 'not-provided' };

/** Collapses every whitespace run (line wraps included) to one space and trims. Pure. */
export function normalizeDigestText(text: string): string {
  return text.replace(WHITESPACE_RUN, ' ').trim();
}

function isDigestNote(note: string): boolean {
  return note.trim().toLowerCase() === DIGEST_NOTE.toLowerCase();
}

/** Up to and including the first '. ' boundary; the whole text when there is none. */
function firstSentence(text: string): string {
  const boundary = text.indexOf(SENTENCE_BOUNDARY);
  return boundary === -1 ? text : text.slice(0, boundary + 1);
}

function absenceReason(normalisedTexts: readonly string[]): DigestAbsenceReason {
  if (normalisedTexts.includes(DIGEST_NONE_LITERAL)) {
    return 'none-literal';
  }
  return normalisedTexts.includes('') ? 'blank' : 'no-abstract';
}

/**
 * Rules (design §4.1): null abstracts → `not-provided`; only `Digest` notes count (any other note
 * is an `abstract-not-digest` issue); texts are whitespace-normalised; `''` and exactly `None` are
 * no digest; no distinct digest left → `absent` with the most specific reason; one → `digest`; two
 * or more → `not-provided` plus a `digest-ambiguous` issue. The headline is the trimmed title (the
 * digest's first sentence if the title is empty); the hash covers prefix, headline and text, so a
 * retitled bill gets a new immutable row rather than a stale headline.
 */
export function mapDigest(
  abstracts: readonly OpenStatesAbstractRecord[] | null,
  billTitle: string,
): MappedDigest {
  if (abstracts === null) {
    return { digest: NOT_PROVIDED, issues: [] };
  }
  const issues: MappingIssue[] = [];
  const normalisedTexts: string[] = [];
  for (const abstract of abstracts) {
    if (!isDigestNote(abstract.note)) {
      issues.push({ kind: 'abstract-not-digest', detail: `note "${abstract.note}"` });
      continue;
    }
    normalisedTexts.push(normalizeDigestText(abstract.abstract));
  }
  const distinctDigests = [
    ...new Set(normalisedTexts.filter((text) => text !== '' && text !== DIGEST_NONE_LITERAL)),
  ];
  const [digestText] = distinctDigests;
  if (digestText === undefined) {
    return { digest: { kind: 'absent', reason: absenceReason(normalisedTexts) }, issues };
  }
  if (distinctDigests.length > 1) {
    issues.push({
      kind: 'digest-ambiguous',
      detail: `${distinctDigests.length} different digests`,
    });
    return { digest: NOT_PROVIDED, issues };
  }
  const trimmedTitle = billTitle.trim();
  const headline = trimmedTitle === '' ? firstSentence(digestText) : trimmedTitle;
  return {
    digest: {
      kind: 'digest',
      headline,
      bodyMarkdown: escapeMarkdownText(digestText),
      structured: { source: 'openstates', note: DIGEST_NOTE },
      inputSha256: sha256Hex(
        new TextEncoder().encode(`${DIGEST_HASH_PREFIX}\n${headline}\n${digestText}`),
      ),
    },
    issues,
  };
}
