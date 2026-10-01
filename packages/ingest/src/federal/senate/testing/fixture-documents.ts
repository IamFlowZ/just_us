/**
 * Test support: reads recorded exchanges and parses their bodies exactly as `getXml` / `getJson`
 * do (shared parser, the same array paths, then the production zod schema).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  fixtureFileName,
  parseXml,
  type RecordedExchange,
  recordedExchangeSchema,
} from '@just-us/shared';
import type { ZodType } from 'zod';
import { fixtureDirectoryFor } from './fixture-directories.js';

/** The recorded exchange for GET `url`. */
export function readRecordedExchange(url: URL): RecordedExchange {
  const file = join(fixtureDirectoryFor(url), fixtureFileName('GET', url));
  return recordedExchangeSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
}

/** The recorded body of GET `url` (throws for a bodiless exchange). */
export function readFixtureBody(url: URL): string {
  const exchange = readRecordedExchange(url);
  if (exchange.response.bodyEncoding !== 'utf8') {
    throw new Error(`Fixture for ${url.href} has no text body`);
  }
  return exchange.response.body;
}

/** Parses an XML fixture the way `http.getXml(url, schema, { xml: { arrayPaths } })` does. */
export function readFixtureXml<T>(url: URL, schema: ZodType<T>, arrayPaths: readonly string[]): T {
  return parseFixtureXml(readFixtureBody(url), schema, arrayPaths);
}

/** Parses XML text (e.g. a fixture body edited in a test) with the shared parser and `schema`. */
export function parseFixtureXml<T>(
  text: string,
  schema: ZodType<T>,
  arrayPaths: readonly string[],
): T {
  const parsed = parseXml(text, { arrayPaths });
  if (!parsed.ok) {
    throw new Error(`Fixture XML is not well-formed: ${parsed.error.message}`);
  }
  return schema.parse(parsed.value);
}

/** Parses a JSON fixture the way `http.getJson(url, schema)` does. */
export function readFixtureJson<T>(url: URL, schema: ZodType<T>): T {
  return schema.parse(JSON.parse(readFixtureBody(url)));
}
