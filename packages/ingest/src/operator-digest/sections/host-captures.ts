/** DUMPS, BOX and ALERTS: pure parsers of what the host's commands printed (M2-26 §4.2). */
import { err, OPERATIONAL_EVENT_LOG_MESSAGE, ok } from '@just-us/shared';
import { z } from 'zod';
import type { AlertSection, DigestSection, DumpSection, HostSection } from '../digest-model.js';
import { toDigestText, toUnitName } from '../digest-text.js';
import { type DigestWindow, isInWindow } from '../digest-window.js';
import { groupBy } from '../group-by.js';
import type { JournalRecord } from '../journal-lines.js';

const MAX_UNIT_NAME_LENGTH = 58;
const MAX_SUMMARY_LENGTH = 200;

/** The CLI prints `null` for an empty prefix. */
const dumpListingSchema = z
  .array(
    z.object({
      key: z.string(),
      size: z.number().int().nonnegative(),
      lastModified: z.iso.datetime({ offset: true }),
    }),
  )
  .nullable();

/** Pure. The S3 listing of dumps/daily/. */
export function parseDumps(text: string, window: DigestWindow): DigestSection<DumpSection> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return err('capture-malformed');
  }
  const listing = dumpListingSchema.safeParse(json);
  if (!listing.success) {
    return err('capture-malformed');
  }
  const newestFirst = (listing.data ?? [])
    .filter(({ key }) => key.endsWith('.dump'))
    .map(({ size, lastModified }) => ({ at: new Date(lastModified), bytes: size }))
    .toSorted((left, right) => right.at.getTime() - left.at.getTime());
  const ofTheWeek = newestFirst.filter(({ at }) => isInWindow(at, window));
  const newest = newestFirst[0];
  return ok({
    inWindow: ofTheWeek.length,
    newest: newest === undefined ? null : { at: newest.at.toISOString(), bytes: newest.bytes },
    oldestInWindowBytes: ofTheWeek.at(-1)?.bytes ?? null,
  });
}

/** `df -B1 --output=size,avail /`: a header, then two numbers. */
const DISK_OUTPUT = /^\s*1B-blocks\s+Avail\s+(\d+)\s+(\d+)\s*$/;
/** `free -b`: total used free shared buff/cache available. */
const MEMORY_LINE = /^Mem:\s+(\d+)\s+\d+\s+\d+\s+\d+\s+\d+\s+(\d+)\s*$/m;
const SWAP_LINE = /^Swap:\s+(\d+)\s+(\d+)\s+\d+\s*$/m;

/** Pure. Disk and memory. */
export function parseHost(diskText: string, memoryText: string): DigestSection<HostSection> {
  const disk = DISK_OUTPUT.exec(diskText);
  const memory = MEMORY_LINE.exec(memoryText);
  const swap = SWAP_LINE.exec(memoryText);
  if (disk === null || memory === null || swap === null) {
    return err('capture-malformed');
  }
  return ok({
    disk: { totalBytes: Number(disk[1]), availableBytes: Number(disk[2]) },
    memory: { totalBytes: Number(memory[1]), availableBytes: Number(memory[2]) },
    swap: { totalBytes: Number(swap[1]), usedBytes: Number(swap[2]) },
  });
}

/** The line just-us-unit-failed writes. */
const alertLineSchema = z.object({
  msg: z.literal(OPERATIONAL_EVENT_LOG_MESSAGE),
  operationalEvent: z.object({ subject: z.string(), summary: z.string() }),
});

/** Pure. The units in a `systemctl --failed --plain --no-legend` listing (first column). */
function parseFailedUnits(text: string): AlertSection['failedUnitsNow'] {
  return text
    .split('\n')
    .map((line) => line.trim().split(/\s+/)[0] ?? '')
    .filter((unit) => unit !== '')
    .map((unit) => toUnitName(unit, MAX_UNIT_NAME_LENGTH));
}

/** Pure. Unit failures from the previous digest on, grouped by unit, newest first. */
export function summarizeAlerts(
  records: readonly JournalRecord[],
  failedUnitsText: string,
  window: DigestWindow,
): AlertSection {
  const newestFirst = records
    .flatMap(({ at, record }) => {
      const line = alertLineSchema.safeParse(record);
      return line.success && at.getTime() >= Date.parse(window.alertsSinceAt)
        ? [
            {
              at,
              subject: toUnitName(line.data.operationalEvent.subject, MAX_UNIT_NAME_LENGTH),
              summary: toDigestText(line.data.operationalEvent.summary, MAX_SUMMARY_LENGTH),
            },
          ]
        : [];
    })
    .toSorted((left, right) => right.at.getTime() - left.at.getTime());
  const bySubject = groupBy(newestFirst, ({ subject }) => subject);
  return {
    alerts: [...bySubject.values()].flatMap((group) => {
      const [newest] = group;
      return newest === undefined
        ? []
        : [
            {
              subject: newest.subject,
              summary: newest.summary,
              count: group.length,
              lastAt: newest.at.toISOString(),
            },
          ];
    }),
    failedUnitsNow: parseFailedUnits(failedUnitsText),
  };
}
