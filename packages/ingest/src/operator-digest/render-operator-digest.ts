/** The digest as plain text (M2-26 §3.8): printable ASCII, at most 80 columns, LF line ends. Pure. */
import type {
  AlertSection,
  CountedText,
  DigestSection,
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
import { unavailableSections } from './digest-model.js';
import { isoWeekOf, lastDayOf } from './digest-window.js';
import { LOOKUP_OUTCOME_GROUPS, type LookupAttemptGroup } from './lookup-outcome-groups.js';

/** Widest line. */
export const DIGEST_LINE_WIDTH = 80;
const EXPECTED_DUMPS_PER_WEEK = 7;
const DAYS_PER_WEEK = 7;
const MAX_LISTED_SCOPES = 40;
const MAX_LISTED_ALERTS = 20;
const MAX_LISTED_UNITS = 20;
const COUNT_WIDTH = 9;
const INDIANAPOLIS = 'America/Indiana/Indianapolis';

const NUMBER_FORMAT = new Intl.NumberFormat('en-US');
const number = (value: number): string => NUMBER_FORMAT.format(value);

function countOf(count: number, singular: string, plural: string = `${singular}s`): string {
  return `${number(count)} ${count === 1 ? singular : plural}`;
}

type DateParts = Readonly<Partial<Record<Intl.DateTimeFormatPartTypes, string>>>;

function dateParts(at: Date, timeZone: string): DateParts {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, value]));
}

/** `Mon Dec 21`, from parts so that no locale punctuation (or a narrow space) gets in. */
function dayLabel(at: Date, timeZone: string): string {
  const { weekday, month, day } = dateParts(at, timeZone);
  return `${weekday} ${month} ${day}`;
}

/** `Mon Dec 21 07:00`, Indianapolis time. */
function clockLabel(instant: string): string {
  const at = new Date(instant);
  const { hour, minute } = dateParts(at, INDIANAPOLIS);
  return `${dayLabel(at, INDIANAPOLIS)} ${hour}:${minute}`;
}

const BYTES_PER_MB = 1_000_000;
const BYTES_PER_GB = 1_000_000_000;

function bytesLabel(bytes: number): string {
  return bytes >= BYTES_PER_GB
    ? `${(bytes / BYTES_PER_GB).toFixed(1)} GB`
    : `${(bytes / BYTES_PER_MB).toFixed(1)} MB`;
}

/**
 * Breaks text at spaces so that no line passes the width; a word longer than a line is cut. The first line
 * starts with `firstIndent`, the others with `indent`.
 */
function wrap(text: string, firstIndent: string, indent: string): readonly string[] {
  const room = DIGEST_LINE_WIDTH - Math.max(firstIndent.length, indent.length);
  const words = text.match(new RegExp(`[^ ]{1,${room}}`, 'g')) ?? [];
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (line !== '' && line.length + 1 + word.length > room) {
      lines.push(line);
      line = word;
    } else {
      line = line === '' ? word : `${line} ${word}`;
    }
  }
  return [...lines, line].map(
    (content, index) => `${index === 0 ? firstIndent : indent}${content}`,
  );
}

const paragraph = (text: string): readonly string[] => wrap(text, '  ', '  ');

/** The first `limit` items, then how many were left out. */
function capped<T>(
  items: readonly T[],
  limit: number,
  render: (item: T) => readonly string[],
): readonly string[] {
  const more = items.length - limit;
  return [
    ...items.slice(0, limit).flatMap(render),
    ...(more > 0 ? [`  ... and ${number(more)} more`] : []),
  ];
}

const UNAVAILABLE_TEXTS: Readonly<Record<SectionUnavailableReason, string>> = {
  'capture-missing': 'a command on the box failed.',
  'capture-malformed': "a command's output could not be read.",
  'database-error': 'the database could not be read.',
  'site-unreadable': 'the release directory could not be read.',
};

function section<T>(
  heading: string,
  content: DigestSection<T>,
  render: (value: T) => readonly string[],
): readonly string[] {
  return [
    '',
    heading,
    ...(content.ok
      ? render(content.value)
      : [`  Not available: ${UNAVAILABLE_TEXTS[content.error]}`]),
  ];
}

const LOOKUP_GROUP_LABELS: Readonly<Record<LookupAttemptGroup, string>> = {
  matched: 'Matched',
  noMatch: 'No match',
  failed: 'Failed',
  turnedAway: 'Turned away',
};

function lookupGroupLine(lookups: LookupSection, group: LookupAttemptGroup): readonly string[] {
  const outcomes = lookups.outcomes.filter(
    ({ outcome }) => LOOKUP_OUTCOME_GROUPS[outcome] === group,
  );
  const figures = `  ${LOOKUP_GROUP_LABELS[group].padEnd(12)}${number(lookups.byGroup[group]).padStart(COUNT_WIDTH)}`;
  // "Matched" has a single outcome, so naming it would repeat the label.
  return group === 'matched' || outcomes.length === 0
    ? [figures]
    : wrap(
        outcomes.map(({ outcome, count }) => `${outcome} ${number(count)}`).join(', '),
        `${figures}   `,
        ' '.repeat(figures.length + 3),
      );
}

function renderLookups(lookups: LookupSection): readonly string[] {
  const unrecognised =
    lookups.unrecognised === 0
      ? []
      : paragraph(
          `${countOf(lookups.unrecognised, 'line')} with an outcome this build does not know, not counted above.`,
        );
  return [
    `  ${'Attempted'.padEnd(12)}${number(lookups.attempted).padStart(COUNT_WIDTH)}`,
    ...lookupGroupLine(lookups, 'matched'),
    ...lookupGroupLine(lookups, 'noMatch'),
    ...lookupGroupLine(lookups, 'failed'),
    ...lookupGroupLine(lookups, 'turnedAway'),
    ...paragraph(
      `Not counted: ${countOf(lookups.notAttempts, 'request')} that ${lookups.notAttempts === 1 ? 'was' : 'were'} not a submitted form, ${number(lookups.synthetic)} of our own checks.`,
    ),
    ...unrecognised,
    '  Checks run from a laptop count as visitors.',
  ];
}

function countedLines(
  texts: readonly CountedText[],
  others: number,
  othersLabel: string,
): readonly string[] {
  const line = (count: number, text: string): readonly string[] =>
    wrap(text, `  ${number(count).padStart(COUNT_WIDTH)}  `, ' '.repeat(COUNT_WIDTH + 4));
  return [
    ...texts.flatMap(({ text, count }) => line(count, text)),
    ...(others > 0 ? line(others, othersLabel) : []),
  ];
}

const SUNDAY_NOT_FOLDED = '  Sunday not yet folded: its views are missing or incomplete.';

function renderPageViews(views: PageViewSection): readonly string[] {
  if (views.kind === 'no-data') {
    return ['  No page-view data yet.'];
  }
  const sunday = views.isSundayFolded ? [] : [SUNDAY_NOT_FOLDED];
  if (views.kind === 'nothing-this-week') {
    return [
      '  No page views recorded this week.',
      `  Last earlier day with data: ${views.lastDay ?? 'none'}. Days are UTC.`,
      ...sunday,
    ];
  }
  const hasReferrers = views.topReferrers.length > 0 || views.otherReferrerViews > 0;
  return [
    `  ${countOf(views.successfulViews, 'page view')}. ${views.daysWithData} of ${DAYS_PER_WEEK} days have data; days are UTC.`,
    ...sunday,
    ...paragraph(
      `All requests but assets: ${views.byStatusClass.map(({ statusClass, count }) => `${statusClass} ${number(count)}`).join(', ')}.`,
    ),
    '  Includes crawlers and our own checks.',
    '  Top pages',
    ...countedLines(views.topPages, views.otherPageViews, '(other pages)'),
    '  From other websites (sent by browsers, can be faked)',
    ...(hasReferrers
      ? countedLines(views.topReferrers, views.otherReferrerViews, '(other or unprintable)')
      : ['    none']),
    ...countedLines([], views.noReferrerViews, '(no website given)'),
  ];
}

const SCOPE_WIDTH = 28;
const INGEST_COLUMN_WIDTHS = [6, 8, 9, 10, 10] as const;

function ingestRow(name: string, cells: readonly string[]): string {
  return `  ${name.padEnd(SCOPE_WIDTH)}${cells
    .map((cell, column) => cell.padStart(INGEST_COLUMN_WIDTHS[column] ?? 0))
    .join('')}`;
}

function renderIngest(ingest: IngestSection): readonly string[] {
  const table =
    ingest.scopes.length === 0
      ? ['  No ingest run started this week.']
      : [
          ingestRow('scope', ['ok', 'failed', 'running', 'inserted', 'updated']),
          ...capped(ingest.scopes, MAX_LISTED_SCOPES, (scope) => [
            ingestRow(
              scope.scope,
              [scope.succeeded, scope.failed, scope.running, scope.inserted, scope.updated].map(
                number,
              ),
            ),
            `    last success ${scope.lastSucceededAt === null ? 'never' : clockLabel(scope.lastSucceededAt)}${scope.failedItems === 0 ? '' : `; ${countOf(scope.failedItems, 'failed item')}`}`,
          ]),
        ];
  const { succeeded, failed } = ingest.pageViewFolds;
  return [
    ...table,
    `  page-view folds: ${number(succeeded)} succeeded, ${number(failed)} failed`,
    '  Details: sudo just-us-logs --unit ingest-federal --since -7d',
  ];
}

const QA_STATUS_ORDER = ['fail', 'warn', 'pass'] as const;

function renderQa(qa: QaSection): readonly string[] {
  return QA_STATUS_ORDER.flatMap((status) =>
    qa.checks
      .filter((check) => check.status === status)
      .flatMap(({ id, detail }) => [
        `  ${status}  ${id}`,
        ...(detail === null
          ? []
          : wrap(
              `${detail.observed} (observed); ${detail.expectation} (expected)`,
              '        ',
              '        ',
            )),
      ]),
  );
}

function renderReleases(releases: ReleaseSection): readonly string[] {
  const { current } = releases;
  return [
    `  Built ${number(releases.built)}, failed ${number(releases.failed)}.`,
    ...(current === null
      ? ['  Current: none']
      : [
          `  Current: ${current.name}, ${countOf(current.htmlPageCount, 'page')}`,
          `    built ${clockLabel(current.builtAt)}`,
        ]),
    ...(releases.held ? ['  HOLD present: timers skip releases until the next deploy.'] : []),
  ];
}

function renderDumps(dumps: DumpSection): readonly string[] {
  const { newest, oldestInWindowBytes } = dumps;
  return [
    `  ${number(dumps.inWindow)} of ${EXPECTED_DUMPS_PER_WEEK} nights.`,
    newest === null
      ? '  Newest: none'
      : `  Newest ${clockLabel(newest.at)}, ${bytesLabel(newest.bytes)}${oldestInWindowBytes === null ? '' : ` (the week's first: ${bytesLabel(oldestInWindowBytes)})`}.`,
  ];
}

function renderHost(host: HostSection): readonly string[] {
  const { disk, memory, swap } = host;
  return [
    `  Disk     ${bytesLabel(disk.availableBytes)} free of ${bytesLabel(disk.totalBytes)}`,
    `  Memory   ${bytesLabel(memory.availableBytes)} available of ${bytesLabel(memory.totalBytes)}; swap ${bytesLabel(swap.usedBytes)} used of ${bytesLabel(swap.totalBytes)}`,
  ];
}

function renderAlerts(alerts: AlertSection): readonly string[] {
  return [
    ...(alerts.alerts.length === 0
      ? ['  No unit failed.']
      : capped(alerts.alerts, MAX_LISTED_ALERTS, ({ subject, summary, count, lastAt }) => [
          ...wrap(`${number(count)}x ${subject}, last ${clockLabel(lastAt)}`, '  ', '      '),
          ...wrap(summary, '      ', '      '),
        ])),
    ...(alerts.failedUnitsNow.length === 0
      ? ['  Units in a failed state now: none']
      : [
          '  Units in a failed state now:',
          ...capped(alerts.failedUnitsNow, MAX_LISTED_UNITS, (unit) => [`    ${unit}`]),
        ]),
  ];
}

function whenPositive(count: number, text: string): readonly string[] {
  return count > 0 ? [text] : [];
}

/** What the operator should read first. */
function concernsOf(digest: OperatorDigest): readonly string[] {
  const { alerts, ingest, qa, releases, dumps, pageViews } = digest;
  const unavailable = unavailableSections(digest).length;
  const alertCount = alerts.ok ? alerts.value.alerts.reduce((sum, { count }) => sum + count, 0) : 0;
  const failedUnits = alerts.ok ? alerts.value.failedUnitsNow.length : 0;
  const failedRuns = ingest.ok
    ? ingest.value.scopes.reduce((sum, { failed }) => sum + failed, 0)
    : 0;
  const failedFolds = ingest.ok ? ingest.value.pageViewFolds.failed : 0;
  const checksWith = (status: 'warn' | 'fail'): number =>
    qa.ok ? qa.value.checks.filter((check) => check.status === status).length : 0;
  const failedReleases = releases.ok ? releases.value.failed : 0;
  const missingDumps = dumps.ok ? EXPECTED_DUMPS_PER_WEEK - dumps.value.inWindow : 0;
  const isSundayMissing =
    pageViews.ok && pageViews.value.kind !== 'no-data' && !pageViews.value.isSundayFolded;
  return [
    ...whenPositive(unavailable, `${countOf(unavailable, 'section')} not available`),
    ...whenPositive(alertCount, countOf(alertCount, 'alert')),
    ...whenPositive(failedUnits, `${countOf(failedUnits, 'unit')} failed now`),
    ...whenPositive(failedRuns, countOf(failedRuns, 'failed ingest run')),
    ...whenPositive(failedFolds, countOf(failedFolds, 'failed page-view fold')),
    ...(isSundayMissing ? ['Sunday not yet folded'] : []),
    ...whenPositive(checksWith('fail'), `QA ${number(checksWith('fail'))} fail`),
    ...whenPositive(checksWith('warn'), `QA ${number(checksWith('warn'))} warn`),
    ...whenPositive(failedReleases, countOf(failedReleases, 'failed release')),
    ...whenPositive(missingDumps, countOf(missingDumps, 'missing dump')),
  ];
}

function headline(digest: OperatorDigest): string {
  const start = new Date(digest.window.startAt);
  const sunday = new Date(lastDayOf(digest.window));
  const { year } = dateParts(sunday, 'UTC');
  return `JUST US, WEEK ${isoWeekOf(digest.window)}: ${dayLabel(start, 'UTC')} TO ${dayLabel(sunday, 'UTC')}, ${year}`.toUpperCase();
}

const ALERT_CURSOR_WARNING =
  'Warning: the previous digest was stamped later than now (a clock jump?), so alerts are listed from one week before this run. Some may be repeated or missing.';

/** Pure. The whole digest, ending in a line break. */
export function renderOperatorDigest(digest: OperatorDigest): string {
  const concerns = concernsOf(digest);
  const lines = [
    headline(digest),
    ...wrap(`Needs a look: ${concerns.length === 0 ? 'nothing' : concerns.join(', ')}`, '', '  '),
    'The week is seven UTC days. Clock times are Indianapolis time.',
    ...(digest.window.alertCursorWasReset === true ? wrap(ALERT_CURSOR_WARNING, '', '  ') : []),
    ...section('LOOKUPS', digest.lookups, renderLookups),
    ...section('PAGES', digest.pageViews, renderPageViews),
    ...section('INGEST RUNS', digest.ingest, renderIngest),
    ...section('QA (run now)', digest.qa, renderQa),
    ...section('RELEASES', digest.releases, renderReleases),
    ...section('DUMPS', digest.dumps, renderDumps),
    ...section('BOX (right now)', digest.host, renderHost),
    ...section(
      `ALERTS SINCE THE LAST DIGEST (${clockLabel(digest.window.alertsSinceAt)})`,
      digest.alerts,
      renderAlerts,
    ),
  ];
  return `${lines.join('\n')}\n`;
}
