/**
 * Postmark payloads for tests. `documentation` bodies are Postmark's own examples, `synthetic` ones are
 * written by us from its documented field names. Recorded replies take over after rollout step 5.
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';

const fixtureSchema = z.object({
  kind: z.enum(['documentation example', 'synthetic']),
  source: z.url(),
  fetchedOn: z.iso.date(),
  note: z.string(),
  body: z.unknown(),
});

export type PostmarkFixtureName =
  | `documentation/${'send-200' | 'batch-200-with-406' | 'webhook-bounce' | 'webhook-subscription-change'}`
  | `synthetic/${'webhook-spam-complaint' | 'suppressions-dump' | 'suppressions-delete'}`;

export function readPostmarkFixture(name: PostmarkFixtureName): unknown {
  const text = readFileSync(new URL(`../postmark/fixtures/${name}.json`, import.meta.url), 'utf8');
  return fixtureSchema.parse(JSON.parse(text)).body;
}
