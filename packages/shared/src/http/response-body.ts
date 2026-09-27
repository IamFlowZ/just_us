import { createHash } from 'node:crypto';
import { scrubStreetAddresses } from '../logging/redaction.js';

/** Longest body preview put into an error or miss. */
export const BODY_PREVIEW_MAX_CHARACTERS = 200;

/** Stands in for a body preview when the host policy has `captureBodyPreview: false`. */
export const BODY_PREVIEW_WITHHELD = '[body preview withheld by host policy]' as const;

/** Only this much of a body is decoded for a preview (bulk zips can be hundreds of MB). */
const BODY_PREVIEW_SCAN_BYTES = 64 * 1_024;

/**
 * Text scrubbed before truncation. Twice the preview length, so an address that straddles the cut is
 * still seen whole by the address pattern and cannot leak as a fragment.
 */
const BODY_PREVIEW_SCRUB_CHARACTERS = 2 * BODY_PREVIEW_MAX_CHARACTERS;

const ELLIPSIS = '…';
const UNPRINTABLE_PATTERN = /[\p{Cc}�]+/gu;
const WHITESPACE_RUN_PATTERN = /\s+/g;
const HTML_DOCUMENT_START_PATTERN = /^(?:﻿)?\s*<(?:!doctype\s+html\b|html\b)/i;
const MARKUP_START_PATTERN = /^(?:﻿)?\s*</;

/** Hex sha256 of the bytes. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Lenient UTF-8 decode (invalid sequences become U+FFFD; a leading BOM is dropped). */
export function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes);
}

/** True when the first non-whitespace character is '<' (XML or HTML where JSON was expected). */
export function looksLikeMarkup(text: string): boolean {
  return MARKUP_START_PATTERN.test(text);
}

/** True for a body that opens like an HTML page (`<!DOCTYPE html` or `<html`), which XML validation can accept. */
export function looksLikeHtmlDocument(text: string): boolean {
  return HTML_DOCUMENT_START_PATTERN.test(text);
}

/** Case-insensitive token test on a Content-Type header value; false when the header is absent. */
export function contentTypeIncludes(contentType: string | null, token: string): boolean {
  return contentType?.toLowerCase().includes(token.toLowerCase()) === true;
}

/**
 * A log-safe glimpse of a body for errors: decoded leniently from at most 64 KiB, control
 * characters and whitespace runs collapsed, street addresses scrubbed, then cut to at most 200
 * characters (the last one an ellipsis when cut).
 */
export function createBodyPreview(bytes: Uint8Array): string {
  const collapsed = decodeUtf8(bytes.subarray(0, BODY_PREVIEW_SCAN_BYTES))
    .replace(UNPRINTABLE_PATTERN, ' ')
    .replace(WHITESPACE_RUN_PATTERN, ' ')
    .trim();
  const scrubbed = scrubStreetAddresses(collapsed.slice(0, BODY_PREVIEW_SCRUB_CHARACTERS));
  return scrubbed.length > BODY_PREVIEW_MAX_CHARACTERS
    ? `${scrubbed.slice(0, BODY_PREVIEW_MAX_CHARACTERS - ELLIPSIS.length)}${ELLIPSIS}`
    : scrubbed;
}
