/**
 * The document `<title>` every page gets from the base layout: "<page title> | just us". Its length
 * is capped because html-validate's `long-title` rule (on in `web-check`) fails titles over 70
 * characters, and search engines cut long titles anyway. html-validate measures the title as written
 * in the HTML source, so an apostrophe counts as the five characters of `&#39;`: lengths here are
 * measured after Astro's own text escaping.
 */
import { escapeHTML } from 'astro/runtime/server/escape.js';

export const SITE_NAME = 'just us';
const DOCUMENT_TITLE_SEPARATOR = ' | ';
/** html-validate `long-title` default: the escaped title text may be at most this long (String#length). */
export const MAX_DOCUMENT_TITLE_CHARACTERS = 70;

/** 'André Carson, U.S. Representative' → 'André Carson, U.S. Representative | just us'. */
export function formatDocumentTitle(pageTitle: string): string {
  return `${pageTitle}${DOCUMENT_TITLE_SEPARATOR}${SITE_NAME}`;
}

/** The length of `text` as Astro writes it into HTML text ("O'Brien" → "O&#39;Brien", 11). */
export function escapedLength(text: string): number {
  return escapeHTML(text).length;
}

/** True when the page title's document title, escaped as Astro writes it, is within MAX_DOCUMENT_TITLE_CHARACTERS. */
export function fitsDocumentTitle(pageTitle: string): boolean {
  return escapedLength(formatDocumentTitle(pageTitle)) <= MAX_DOCUMENT_TITLE_CHARACTERS;
}
