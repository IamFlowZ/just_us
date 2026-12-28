/**
 * Collects the operator digest (M2-26 §4.3): one section after another, each failure contained in its
 * own section. "The database could not be read" is the most useful thing a digest can say that week.
 */
import type { Database } from '@just-us/db';
import { type Clock, err, type Logger, ok, type Result } from '@just-us/shared';
import type { OwnHosts } from '../page-views/referrer-host.js';
import { collectQaReport } from '../qa/collect-qa-report.js';
import { DIGEST_CAPTURES, type DigestCaptureName, type DigestCaptureReader } from './captures.js';
import type {
  AlertSection,
  DigestSection,
  DigestSectionName,
  DumpSection,
  HostSection,
  IngestSection,
  LookupSection,
  OperatorDigest,
  PageViewSection,
  QaSection,
  ReleaseSection,
  SectionUnavailableReason,
} from './digest-model.js';
import { type DigestWindow, parseDigestWindow } from './digest-window.js';
import { type JournalRecord, readJournalRecords } from './journal-lines.js';
import type { PublishedSiteReader } from './published-site.js';
import { parseDumps, parseHost, summarizeAlerts } from './sections/host-captures.js';
import { readIngestScopeRows, summarizeIngestRuns } from './sections/ingest-runs.js';
import { summarizeLookups } from './sections/lookups.js';
import { pagePathCandidates, readPageViewRows, summarizePageViews } from './sections/page-views.js';
import { readFailedLatestRuns, summarizeQa } from './sections/qa.js';
import { type ReleaseDirectoryState, summarizeReleases } from './sections/releases.js';

/** What {@link collectOperatorDigest} works with. */
export interface OperatorDigestDependencies {
  readonly db: Database;
  readonly clock: Pick<Clock, 'now'>;
  readonly logger: Logger;
  readonly captures: DigestCaptureReader;
  readonly site: PublishedSiteReader;
  /** This site's hosts, never listed as referrers. */
  readonly ownHosts: OwnHosts;
}

/** Runs one read. A throw becomes `reason`, with the error in the log. */
async function contained<T>(
  { logger }: OperatorDigestDependencies,
  section: DigestSectionName,
  reason: SectionUnavailableReason,
  read: () => Promise<T>,
): Promise<Result<T, SectionUnavailableReason>> {
  try {
    return ok(await read());
  } catch (error) {
    logger.error({ err: error, section, reason }, 'Digest section is not available');
    return err(reason);
  }
}

async function journal(
  { captures }: OperatorDigestDependencies,
  name: DigestCaptureName,
): Promise<DigestSection<readonly JournalRecord[]>> {
  const lines = await captures.lines(name);
  return lines === null ? err('capture-missing') : readJournalRecords(lines);
}

async function text(
  { captures }: OperatorDigestDependencies,
  name: DigestCaptureName,
): Promise<DigestSection<string>> {
  const content = await captures.text(name);
  return content === null ? err('capture-missing') : ok(content);
}

async function collectLookups(
  deps: OperatorDigestDependencies,
  window: DigestWindow,
): Promise<DigestSection<LookupSection>> {
  const web = await journal(deps, DIGEST_CAPTURES.lookups);
  const synthetic = await journal(deps, DIGEST_CAPTURES.synthetic);
  if (!web.ok) {
    return web;
  }
  return synthetic.ok ? ok(summarizeLookups(web.value, synthetic.value, window)) : synthetic;
}

async function collectPageViews(
  deps: OperatorDigestDependencies,
  window: DigestWindow,
): Promise<DigestSection<PageViewSection>> {
  const rows = await contained(deps, 'pageViews', 'database-error', () =>
    readPageViewRows(deps.db, window),
  );
  if (!rows.ok) {
    return rows;
  }
  const published = await contained(deps, 'pageViews', 'site-unreadable', () =>
    deps.site.publishedPathsAmong(pagePathCandidates(rows.value)),
  );
  return published.ok
    ? ok(summarizePageViews(rows.value, published.value, deps.ownHosts))
    : published;
}

async function collectIngest(
  deps: OperatorDigestDependencies,
  window: DigestWindow,
): Promise<DigestSection<IngestSection>> {
  const rows = await contained(deps, 'ingest', 'database-error', () =>
    readIngestScopeRows(deps.db, window),
  );
  return rows.ok ? ok(summarizeIngestRuns(rows.value)) : rows;
}

async function collectQa(deps: OperatorDigestDependencies): Promise<DigestSection<QaSection>> {
  return contained(deps, 'qa', 'database-error', async () => {
    const report = await collectQaReport(deps);
    return summarizeQa(report.checks, await readFailedLatestRuns(deps.db));
  });
}

async function collectReleases(
  deps: OperatorDigestDependencies,
  window: DigestWindow,
): Promise<DigestSection<ReleaseSection>> {
  const records = await journal(deps, DIGEST_CAPTURES.releases);
  if (!records.ok) {
    return records;
  }
  const site = await contained(
    deps,
    'releases',
    'site-unreadable',
    async (): Promise<ReleaseDirectoryState> => ({
      manifests: await deps.site.releaseManifests(),
      currentReleaseName: await deps.site.currentReleaseName(),
      held: await deps.site.isHeld(),
    }),
  );
  return site.ok ? summarizeReleases(records.value, site.value, window) : site;
}

async function collectDumps(
  deps: OperatorDigestDependencies,
  window: DigestWindow,
): Promise<DigestSection<DumpSection>> {
  const listing = await text(deps, DIGEST_CAPTURES.dumps);
  return listing.ok ? parseDumps(listing.value, window) : listing;
}

async function collectHost(deps: OperatorDigestDependencies): Promise<DigestSection<HostSection>> {
  const disk = await text(deps, DIGEST_CAPTURES.disk);
  const memory = await text(deps, DIGEST_CAPTURES.memory);
  if (!disk.ok) {
    return disk;
  }
  return memory.ok ? parseHost(disk.value, memory.value) : memory;
}

async function collectAlerts(
  deps: OperatorDigestDependencies,
  window: DigestWindow,
): Promise<DigestSection<AlertSection>> {
  const records = await journal(deps, DIGEST_CAPTURES.alerts);
  const failedUnits = await text(deps, DIGEST_CAPTURES.failedUnits);
  if (!records.ok) {
    return records;
  }
  return failedUnits.ok
    ? ok(summarizeAlerts(records.value, failedUnits.value, window))
    : failedUnits;
}

/**
 * Every section, or why it is missing.
 * @throws DigestWindowError when window.json is absent or invalid.
 */
export async function collectOperatorDigest(
  deps: OperatorDigestDependencies,
): Promise<OperatorDigest> {
  const window = parseDigestWindow(await deps.captures.text(DIGEST_CAPTURES.window));
  return {
    window,
    lookups: await collectLookups(deps, window),
    pageViews: await collectPageViews(deps, window),
    ingest: await collectIngest(deps, window),
    qa: await collectQa(deps),
    releases: await collectReleases(deps, window),
    dumps: await collectDumps(deps, window),
    host: await collectHost(deps),
    alerts: await collectAlerts(deps, window),
  };
}
