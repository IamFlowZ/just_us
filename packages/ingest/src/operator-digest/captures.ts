/** The files deploy/bin/just-us-digest writes for the renderer: raw command output (M2-26 §3.2, §4.2). */
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { readFileLines } from '../page-views/rolled-log-directory.js';

/** File names in the capture directory; the host script writes the same ones (a test compares them). */
export const DIGEST_CAPTURES = {
  /** { startAt, endAt, alertsSinceAt, collectedAt } in epoch seconds. */
  window: 'window.json',
  /** journalctl -o json, SYSLOG_IDENTIFIER=just-us-web. */
  lookups: 'lookups.ndjson',
  /** SYSLOG_IDENTIFIER=just-us-synthetic: what our own smoke check and probe sent. */
  synthetic: 'synthetic.ndjson',
  /** --unit just-us-site-release.service. */
  releases: 'releases.ndjson',
  /** SYSLOG_IDENTIFIER=just-us-alert, since the previous digest. */
  alerts: 'alerts.ndjson',
  /** systemctl --failed --plain --no-legend. */
  failedUnits: 'failed-units.txt',
  /** aws s3api list-objects-v2 over dumps/daily/. */
  dumps: 'dumps.json',
  /** df -B1 --output=size,avail / */
  disk: 'disk.txt',
  /** free -b */
  memory: 'memory.txt',
} as const;
/** A capture's file name. */
export type DigestCaptureName = (typeof DIGEST_CAPTURES)[keyof typeof DIGEST_CAPTURES];

/** Reads the capture directory. `null`: the capture is absent, because its host command failed. */
export interface DigestCaptureReader {
  readonly lines: (name: DigestCaptureName) => Promise<AsyncIterable<string> | null>;
  readonly text: (name: DigestCaptureName) => Promise<string | null>;
}

/** True for "no such file or directory". */
export function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/** The captures in `directory`. */
export function openCaptureDirectory(directory: string): DigestCaptureReader {
  const orNull = async <T>(read: Promise<T>): Promise<T | null> => {
    try {
      return await read;
    } catch (error) {
      if (isMissingFileError(error)) {
        return null;
      }
      throw error;
    }
  };
  return Object.freeze<DigestCaptureReader>({
    lines: async (name) => {
      const path = join(directory, name);
      return (await orNull(stat(path))) === null ? null : readFileLines(path);
    },
    text: (name) => orNull(readFile(join(directory, name), 'utf8')),
  });
}
