/** `votes.documents` as stored (`[{ type, number, title }]`, json-types.ts): file order kept. */
import type { VoteDocument } from '@just-us/db';
import { z } from 'zod';
import { parseStoredJson } from './stored-json.js';

export const voteDocumentsSchema = z.array(
  z.object({ type: z.string(), number: z.string().nullable(), title: z.string().nullable() }),
);

/** Parses one vote's documents (naturalKey: '<source> <source_id>'). */
export function parseVoteDocuments(
  storedDocuments: unknown,
  naturalKey: string,
): readonly VoteDocument[] {
  return parseStoredJson(voteDocumentsSchema, storedDocuments, {
    table: 'votes',
    naturalKey,
    column: 'documents',
  }).map((document) => ({ type: document.type, number: document.number, title: document.title }));
}
