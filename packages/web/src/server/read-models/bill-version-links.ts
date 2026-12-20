/** `bill_versions.links` as stored (`[{ media_type, url }]`, json-types.ts) → view links. */
import { z } from 'zod';
import type { BillVersionLinkView } from './bill-page-view.js';
import { parseStoredJson } from './stored-json.js';

/** Only absolute http(s) URLs: a stored `javascript:` or `data:` link must never reach a page (M2-07). */
const readerUrlSchema = z
  .string()
  .min(1)
  .refine((url) => URL.canParse(url) && ['http:', 'https:'].includes(new URL(url).protocol), {
    message: 'not an absolute http(s) URL',
  });

export const billVersionLinksSchema = z.array(
  z.object({ media_type: z.string().min(1), url: readerUrlSchema }),
);

/** Parses the links of one version (naturalKey: '<bill slug> <version source key>'), in stored order. */
export function parseBillVersionLinks(
  storedLinks: unknown,
  naturalKey: string,
): readonly BillVersionLinkView[] {
  return parseStoredJson(billVersionLinksSchema, storedLinks, {
    table: 'bill_versions',
    naturalKey,
    column: 'links',
  }).map((link) => ({ mediaType: link.media_type, url: link.url }));
}
