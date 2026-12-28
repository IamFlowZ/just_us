/** The directory of rolled access-log files the host script hands to the jobs container (M2-25 §3.4). */
import { createReadStream } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

/** 'access-2026-12-29T00-00-00.002-time.log'; Caddy ends the name with why it rolled. */
export const ROLLED_LOG_FILE_NAME =
  /^access-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}-[a-z]+\.log$/;

/** The rolled files waiting to be folded. */
export interface RolledLogDirectory {
  /** Regular files with a rolled-log name (no symlinks), oldest first. */
  readonly listFiles: () => Promise<readonly string[]>;
  readonly readLines: (fileName: string) => AsyncIterable<string>;
  readonly deleteFile: (fileName: string) => Promise<void>;
}

/**
 * Lines of a file. Iterates the stream itself rather than node:readline, so that a read error ends the
 * loop with that error instead of a silently short file.
 */
export async function* readFileLines(path: string): AsyncGenerator<string> {
  let remainder = '';
  for await (const chunk of createReadStream(path, { encoding: 'utf8' })) {
    const pieces = `${remainder}${String(chunk)}`.split('\n');
    remainder = pieces.pop() ?? '';
    yield* pieces;
  }
  if (remainder !== '') {
    yield remainder;
  }
}

/** Opens `path`. Nothing is read until `listFiles`. */
export function openRolledLogDirectory(path: string): RolledLogDirectory {
  const pathOf = (fileName: string): string => {
    if (!ROLLED_LOG_FILE_NAME.test(fileName)) {
      throw new RangeError(`not a rolled access-log file name: ${JSON.stringify(fileName)}`);
    }
    return join(path, fileName);
  };
  return Object.freeze<RolledLogDirectory>({
    listFiles: async () => {
      const entries = await readdir(path, { withFileTypes: true });
      // The names start with a fixed-width UTC stamp, so name order is age order.
      return entries
        .filter((entry) => entry.isFile() && ROLLED_LOG_FILE_NAME.test(entry.name))
        .map((entry) => entry.name)
        .toSorted();
    },
    readLines: (fileName) => readFileLines(pathOf(fileName)),
    deleteFile: (fileName) => rm(pathOf(fileName)),
  });
}
