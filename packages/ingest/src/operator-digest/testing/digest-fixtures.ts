/** Test helper: the derived captures in ./fixtures, and the week they describe. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DIGEST_CAPTURES, type DigestCaptureName, type DigestCaptureReader } from '../captures.js';
import { type DigestWindow, parseDigestWindow } from '../digest-window.js';
import { type JournalRecord, readJournalRecords } from '../journal-lines.js';

/** The fixture directory, for tests that read it as the container would. */
export const FIXTURE_DIRECTORY = fileURLToPath(new URL('../fixtures', import.meta.url));

export function readFixture(name: DigestCaptureName): string {
  return readFileSync(`${FIXTURE_DIRECTORY}/${name}`, 'utf8');
}

/** Monday Dec 21 to Sunday Dec 27, 2026. */
export const FIXTURE_WINDOW: DigestWindow = parseDigestWindow(readFixture(DIGEST_CAPTURES.window));

export async function* linesOf(text: string): AsyncGenerator<string> {
  yield* text.split('\n');
}

export async function fixtureRecords(name: DigestCaptureName): Promise<readonly JournalRecord[]> {
  const records = await readJournalRecords(linesOf(readFixture(name)));
  if (!records.ok) {
    throw new Error(`fixture ${name}: ${records.error}`);
  }
  return records.value;
}

/** One journal line as journalctl -o json prints it. */
export function journalLine(record: unknown, at: string): string {
  return JSON.stringify({
    __REALTIME_TIMESTAMP: String(Date.parse(at) * 1_000),
    MESSAGE: typeof record === 'string' ? record : JSON.stringify(record),
  });
}

/** Captures held in memory; a missing name is a capture that failed. */
export function captureReaderOf(
  captures: Readonly<Partial<Record<DigestCaptureName, string>>>,
): DigestCaptureReader {
  return {
    lines: async (name) => {
      const text = captures[name];
      return text === undefined ? null : linesOf(text);
    },
    text: async (name) => captures[name] ?? null,
  };
}

/** Every fixture capture. */
export function fixtureCaptures(): Readonly<Record<DigestCaptureName, string>> {
  return Object.fromEntries(
    Object.values(DIGEST_CAPTURES).map((name) => [name, readFixture(name)]),
  ) as Record<DigestCaptureName, string>;
}
