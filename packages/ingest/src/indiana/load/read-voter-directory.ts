/**
 * Reads the voter directory's rows (design §3.10): every Open States legislator with the aliases and
 * merged ids kept in `raw` (S1: `other_names` live in `legislators.raw`, so a deactivated member's
 * aliases still resolve), plus their live terms, open and closed.
 */
import { type Chamber, type DatabaseExecutor, legislators, notRemoved, terms } from '@just-us/db';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { VoterDirectoryEntry } from '../resolve/voter-directory.js';

/** The parts of a stored person payload the resolver reads; anything else is ignored. */
const storedPersonAliasesSchema = z
  .object({
    other_names: z.array(z.object({ name: z.string() }).loose()).catch([]),
    other_identifiers: z
      .array(z.object({ identifier: z.string(), scheme: z.string() }).loose())
      .catch([]),
  })
  .loose();

const OPENSTATES_PERSON_ID_PREFIX = 'ocd-person/';

/** One directory entry per Open States legislator (inactive ones included). */
export async function readVoterDirectoryEntries(
  executor: DatabaseExecutor,
): Promise<readonly VoterDirectoryEntry[]> {
  const people = await executor
    .select({
      id: legislators.id,
      sourceId: legislators.sourceId,
      displayName: legislators.displayName,
      givenName: legislators.givenName,
      familyName: legislators.familyName,
      slug: legislators.slug,
      raw: legislators.raw,
    })
    .from(legislators)
    .where(eq(legislators.source, 'openstates'));
  const liveTerms = await executor
    .select({
      legislatorId: terms.legislatorId,
      chamber: terms.chamber,
      startOn: terms.startOn,
      endOn: terms.endOn,
      startSource: terms.startSource,
    })
    .from(terms)
    .innerJoin(legislators, eq(legislators.id, terms.legislatorId))
    .where(and(eq(legislators.source, 'openstates'), notRemoved(terms)));
  const termsByLegislator = new Map<string, (typeof liveTerms)[number][]>();
  for (const term of liveTerms) {
    termsByLegislator.set(term.legislatorId, [
      ...(termsByLegislator.get(term.legislatorId) ?? []),
      term,
    ]);
  }
  return people.map((person): VoterDirectoryEntry => {
    const stored = storedPersonAliasesSchema.safeParse(person.raw ?? {});
    const aliases = stored.success ? stored.data : { other_names: [], other_identifiers: [] };
    const mergedIds = aliases.other_identifiers
      .filter(
        (identifier) =>
          identifier.scheme === 'openstates' &&
          identifier.identifier.startsWith(OPENSTATES_PERSON_ID_PREFIX) &&
          identifier.identifier !== person.sourceId,
      )
      .map((identifier) => identifier.identifier);
    const personTerms = termsByLegislator.get(person.id) ?? [];
    const chambers: Chamber[] = [...new Set(personTerms.map((term) => term.chamber))];
    return {
      legislatorId: person.id,
      personIds: [person.sourceId, ...mergedIds],
      displayName: person.displayName,
      givenName: person.givenName,
      familyName: person.familyName,
      otherNames: aliases.other_names.map((otherName) => otherName.name),
      chambers,
      terms: personTerms
        .map((term) => ({
          chamber: term.chamber,
          startOn: term.startOn,
          endOn: term.endOn,
          startSource: term.startSource,
        }))
        .sort((left, right) => left.startOn.localeCompare(right.startOn)),
      slug: person.slug,
    };
  });
}
