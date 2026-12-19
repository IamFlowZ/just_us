/** `bill_versions.links` as stored (`[{ media_type, url }]`, json-types.ts) → view links. */
import { z } from 'zod';
import type { BillVersionLinkView } from './bill-page-view.js';
import { parseStoredJson } from './stored-json.js';

export const billVersionLinksSchema = z.array(
  z.object({ media_type: z.string().min(1), url: z.string().min(1) }),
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
