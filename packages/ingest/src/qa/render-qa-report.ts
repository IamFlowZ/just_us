/**
 * The human form of the QA report. Pure: sections in report order, aligned columns, numbers in
 * en-US form, lists cut at 25 lines with '… and N more' (the JSON keeps everything).
 */
import type { QaReport, QaRunCounts, QaVoteGroup } from './qa-report.js';

/** Lines a list prints before '… and N more'. */
export const QA_TEXT_LIST_LIMIT = 25;
/** The note under TABLES (M1-08 AC12: read `removed` knowing it includes one-time re-keys). */
export const REMOVED_INCLUDES_REKEYS_NOTE = '`removed` includes one-time re-keys: see REMOVALS';

const NUMBER_FORMAT = new Intl.NumberFormat('en-US');
const COLUMN_GAP = '  ';

function number(value: number | null): string {
  return value === null ? '—' : NUMBER_FORMAT.format(value);
}

function orDash(value: string | null): string {
  return value === null || value === '' ? '—' : value;
}

/** Column alignment. */
type Align = 'left' | 'right';

/** Pads every cell to its column's width; numbers align right. */
function renderTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  align: readonly Align[],
): readonly string[] {
  const widths = headers.map((header, column) =>
    Math.max(header.length, ...rows.map((row) => (row[column] ?? '').length)),
  );
  const line = (cells: readonly string[]): string =>
    cells
      .map((cell, column) => {
        const width = widths[column] ?? cell.length;
        return align[column] === 'right' ? cell.padStart(width) : cell.padEnd(width);
      })
      .join(COLUMN_GAP)
      .trimEnd();
  return [line(headers), ...rows.map(line)].map((text) => `  ${text}`);
}

/** The first QA_TEXT_LIST_LIMIT rows, then '… and N more'. */
function capped<T>(
  items: readonly T[],
  render: (shown: readonly T[]) => readonly string[],
): readonly string[] {
  const shown = items.slice(0, QA_TEXT_LIST_LIMIT);
  const more = items.length - shown.length;
  return [...render(shown), ...(more > 0 ? [`  … and ${number(more)} more`] : [])];
}

function section(title: string, body: readonly string[]): readonly string[] {
  return ['', title, ...(body.length === 0 ? ['  (none)'] : body)];
}

function describeCounts(counts: QaRunCounts): string {
  const kinds = Object.entries(counts.failedByKind)
    .map(([kind, n]) => `${kind} ${n}`)
    .join(', ');
  const failed = `failed ${number(counts.failed)}${kinds === '' ? '' : ` (${kinds})`}`;
  return [
    `fetched ${number(counts.fetched)}`,
    `inserted ${number(counts.inserted)}`,
    `updated ${number(counts.updated)}`,
    `unchanged ${number(counts.unchanged)}`,
    `restored ${number(counts.restored)}`,
    `removed ${number(counts.removed)}`,
    `skipped ${number(counts.skipped)}`,
    failed,
  ].join(', ');
}

function voteSession(group: QaVoteGroup): string {
  return group.congressSession === null
    ? group.session
    : `${group.session}-${group.congressSession}`;
}

function checksSection(report: QaReport): readonly string[] {
  return renderTable(
    ['status', 'check', 'observed', 'expected'],
    report.checks.map((qaCheck) => [
      qaCheck.status.toUpperCase(),
      qaCheck.id,
      qaCheck.observed,
      qaCheck.expectation,
    ]),
    ['left', 'left', 'left', 'left'],
  );
}

function tablesSection(report: QaReport): readonly string[] {
  return [
    `  note: ${REMOVED_INCLUDES_REKEYS_NOTE}`,
    ...renderTable(
      ['table', 'total', 'live', 'removed', 'hidden', 'digest'],
      report.tables.map((table) => [
        table.table,
        number(table.total),
        number(table.live),
        number(table.removed),
        number(table.hiddenUnderRemovedParent),
        table.digest,
      ]),
      ['left', 'right', 'right', 'right', 'right', 'left'],
    ),
  ];
}

function runsSection(report: QaReport): readonly string[] {
  return report.runs.flatMap((run) => [
    `  ${run.scope} (${run.source}): last run ${run.latest.startedAt} ${run.latest.status}${run.latest.error === null ? '' : ` (${run.latest.error})`}`,
    `    watermark ${orDash(run.watermark)}; last full pass ${orDash(run.lastFullPassAt)}; source modified ${orDash(run.sourceModifiedAt)}; latest update seen ${orDash(run.latestSourceUpdateSeen)}`,
    `    counts: ${describeCounts(run.latest.counts)}; holds expired ${number(run.latest.counts.holdsExpired)}; expired holds on record ${number(run.unresolvedExpiredHolds.count)}${run.unresolvedExpiredHolds.oldestAt === null ? '' : ` since ${run.unresolvedExpiredHolds.oldestAt}`}; votes moved (all runs) ${number(run.votesMovedTotal)}${run.staleRunning > 0 ? `; STALE RUNNING ${run.staleRunning}` : ''}`,
  ]);
}

function sessionsSection(report: QaReport): readonly string[] {
  return capped(report.sessions, (shown) =>
    renderTable(
      ['level', 'session', 'name', 'active', 'start', 'end', 'bulk csv'],
      shown.map((session) => [
        session.level,
        session.identifier,
        session.name,
        session.isActive ? 'yes' : 'no',
        orDash(session.startOn),
        orDash(session.endOn),
        orDash(session.bulkCsvUrl),
      ]),
      ['left', 'left', 'left', 'left', 'left', 'left', 'left'],
    ),
  );
}

function rosterSection(report: QaReport): readonly string[] {
  const { roster } = report;
  return [
    `  Indiana on ${roster.indianaDate}:`,
    ...roster.indiana.map(
      (seats) =>
        `    ${seats.chamber}: ${number(seats.filled)} of ${number(seats.seats)} seats filled; vacant ${seats.vacantDistricts.length === 0 ? 'none' : seats.vacantDistricts.join(', ')}; overfull ${seats.overfullDistricts.length === 0 ? 'none' : seats.overfullDistricts.join(', ')}`,
    ),
    `  Federal delegation, congress ${roster.federal.congress}:`,
    ...renderTable(
      ['chamber', 'name', 'bioguide', 'lis'],
      roster.federal.members.map((member) => [
        member.chamber,
        member.name,
        orDash(member.bioguide),
        orDash(member.lis),
      ]),
      ['left', 'left', 'left', 'left'],
    ).map((line) => `  ${line}`),
  ];
}

function billsSection(report: QaReport): readonly string[] {
  return [
    ...billGroupsTable(report),
    ...federalDetailPendingLines(report),
    ...latestActionDriftLines(report),
  ];
}

/** M2-18 U3: one line per congress with partial federal bills, then its overdue bills. */
function federalDetailPendingLines(report: QaReport): readonly string[] {
  return report.federalDetailPending.flatMap((entry) => [
    `  ${entry.scope}: ${number(entry.partialBills)} without detail; most runs since created ${number(entry.maxRunsSinceCreated)}; ${number(entry.overdueAtWarn)} overdue (warn), ${number(entry.overdueAtFail)} (fail)`,
    ...entry.overdue.map((bill) => `    ${bill.slug} ${number(bill.runsSinceCreated)} runs`),
  ]);
}

/** M2-18 U1: one line per bill source. */
function latestActionDriftLines(report: QaReport): readonly string[] {
  return report.latestActionDrift.map(
    (entry) =>
      `  latest-action drift ${entry.source}: ${number(entry.drifted)} of ${number(entry.billsWithLiveActions)} bills with live actions${entry.exampleSlugs.length > 0 ? ` (${entry.exampleSlugs.join(', ')})` : ''}`,
  );
}

function billGroupsTable(report: QaReport): readonly string[] {
  return renderTable(
    [
      'level',
      'source',
      'session',
      'type',
      'bills',
      'partial',
      'no live version',
      'tracked sponsor',
      'vote linked',
      'partial linked',
    ],
    report.bills.map((group) => [
      group.level,
      group.source,
      group.session,
      group.billType,
      number(group.bills),
      number(group.partial),
      number(group.withoutLiveVersions),
      number(group.withTrackedSponsorship),
      number(group.voteLinked),
      number(group.partialLinked),
    ]),
    ['left', 'left', 'left', 'left', 'right', 'right', 'right', 'right', 'right', 'right'],
  );
}

/** M2-11: LSA digest coverage per Indiana session, then summary provenance. */
function digestsSection(report: QaReport): readonly string[] {
  const provenance = Object.entries(report.summaryProvenance.byGenerator)
    .map(([generator, rows]) => `${generator} ${number(rows)}`)
    .join(', ');
  return [
    ...(report.digests.length === 0
      ? []
      : renderTable(
          [
            'session',
            'bills+jr',
            'with digest',
            'none upstream',
            'vehicle',
            'resolutions',
            'with digest',
            'not current',
            'deferred',
            'several current',
          ],
          report.digests.map((coverage) => [
            coverage.session,
            number(coverage.eligibleBills),
            number(coverage.eligibleWithCurrentDigest),
            number(coverage.eligibleWithoutSourceDigest),
            number(coverage.vehicleBillsWithoutSourceDigest),
            number(coverage.resolutions),
            number(coverage.resolutionsWithCurrentDigest),
            number(coverage.sourceDigestNotCurrent),
            number(coverage.sourceDigestDeferred),
            number(coverage.multipleCurrentDigests),
          ]),
          ['left', 'right', 'right', 'right', 'right', 'right', 'right', 'right', 'right', 'right'],
        )),
    ...report.digests.flatMap((coverage) =>
      (
        [
          ['not current', coverage.examples.sourceDigestNotCurrent],
          ['deferred (no version yet)', coverage.examples.sourceDigestDeferred],
          ['several current', coverage.examples.multipleCurrentDigests],
          [
            'no digest upstream, not a vehicle bill',
            coverage.examples.nonVehicleWithoutSourceDigest,
          ],
        ] as const
      )
        .filter(([, identifiers]) => identifiers.length > 0)
        .map(([label, identifiers]) => `  ${coverage.session} ${label}: ${identifiers.join(', ')}`),
    ),
    `  summaries by generator: ${provenance === '' ? 'none' : provenance}; not official text ${number(report.summaryProvenance.generatedRows)}`,
  ];
}

function votesSection(report: QaReport): readonly string[] {
  return [
    ...renderTable(
      [
        'source',
        'chamber',
        'session',
        'votes',
        'removed',
        'no bill',
        'positions',
        'unresolved',
        'no positions',
        'mismatches',
        'clerk',
        'low tally',
        'latest update',
      ],
      report.votes.map((group) => [
        group.source,
        group.chamber,
        voteSession(group),
        number(group.votes),
        number(group.removedVotes),
        number(group.withoutBill),
        number(group.positions),
        number(group.unresolvedPositions),
        number(group.votesWithoutPositions),
        number(group.positionCountMismatches),
        number(group.clerkSourced),
        number(group.implausibleTallies),
        orDash(group.latestSourceUpdate),
      ]),
      [
        'left',
        'left',
        'left',
        'right',
        'right',
        'right',
        'right',
        'right',
        'right',
        'right',
        'right',
        'right',
        'left',
      ],
    ),
    ...report.votes.flatMap((group) => {
      const kinds = Object.entries(group.withoutBillByMotionKind);
      const examples = Object.entries(group.examples).filter(([, ids]) => ids.length > 0);
      return [
        ...(kinds.length === 0
          ? []
          : [
              `  ${group.source} ${group.chamber} ${voteSession(group)} without a bill: ${kinds.map(([kind, n]) => `${kind} ${number(n)}`).join(', ')}`,
            ]),
        ...examples.map(
          ([anomaly, ids]) =>
            `  ${group.source} ${group.chamber} ${voteSession(group)} ${anomaly}: ${ids.join(', ')}`,
        ),
      ];
    }),
  ];
}

function namesSection(
  names: QaReport['unresolved']['voters'],
  parentNoun: string,
): readonly string[] {
  return capped(names, (shown) =>
    renderTable(
      ['source', 'session', 'chamber', 'name', 'rows', parentNoun],
      shown.map((name) => [
        name.source,
        name.session,
        orDash(name.chamber),
        name.name,
        number(name.rows),
        number(name.parents),
      ]),
      ['left', 'left', 'left', 'left', 'right', 'right'],
    ),
  );
}

function ratesLines(report: QaReport): readonly string[] {
  return report.unresolved.rates.map(
    (rate) =>
      `  ${rate.level} ${rate.kind}: ${number(rate.unresolved)} of ${number(rate.total)} unresolved`,
  );
}

function presidingOfficerSection(report: QaReport): readonly string[] {
  return report.presidingOfficer.map(
    (group) =>
      `  ${group.session} ${group.chamber}: ${number(group.positions)} positions, ${number(group.unresolved)} unresolved; credited to ${group.legislators.length === 0 ? 'nobody' : group.legislators.map((legislator) => `${legislator.name} (${number(legislator.votes)})`).join(', ')}`,
  );
}

function voterChamberSection(report: QaReport): readonly string[] {
  return report.voterChamberMismatches.map(
    (mismatch) =>
      `  ${mismatch.kind} ${mismatch.session} ${mismatch.chamber}: '${mismatch.voterName}' → ${mismatch.legislatorSlug} (${mismatch.legislatorName}): ${number(mismatch.positions)} positions on ${number(mismatch.votes)} votes`,
  );
}

function openFirstTermSection(report: QaReport): readonly string[] {
  const starts = report.indianaOpenTermStarts;
  return [
    `  open Indiana terms: ${number(starts.published)} published starts, ${number(starts.derived)} derived`,
    ...report.openFirstTermSeatings.map(
      (seating) =>
        `  ${seating.session} ${seating.chamber}: ${seating.legislatorSlug} (${seating.legislatorName}): ${number(seating.positions)} positions on ${number(seating.votes)} ${seating.votes === 1 ? 'vote' : 'votes'}, ${seating.earliestVotedOn}..${seating.latestVotedOn}; first term starts ${seating.termStartOn} (${seating.termStartSource})`,
    ),
  ];
}

function removalsSection(report: QaReport): readonly string[] {
  return renderTable(
    ['table', 'removed', 'superseded (re-keys)', 'vanished'],
    report.removals.map((removal) => [
      removal.table,
      number(removal.removed),
      number(removal.superseded),
      number(removal.vanished),
    ]),
    ['left', 'right', 'right', 'right'],
  );
}

function identitySection(report: QaReport): readonly string[] {
  const { identity } = report;
  return [
    `  Indiana person-id conflicts: ${identity.indianaPersonIdConflicts.length === 0 ? 'none' : identity.indianaPersonIdConflicts.map((conflict) => `${conflict.personId} (${conflict.legislators.join(', ')})`).join('; ')}`,
    `  federal members missing identifiers: ${identity.federalMissingIdentifiers.length === 0 ? 'none' : identity.federalMissingIdentifiers.map((member) => `${member.name} (${member.missing.join(', ')})`).join('; ')}`,
    `  federal identifiers on state legislators: ${identity.federalIdentifiersOnStateLegislators.length === 0 ? 'none' : identity.federalIdentifiersOnStateLegislators.map((holder) => `${holder.name} ${holder.scheme} ${holder.value}`).join('; ')}`,
    `  latest crosswalk: ${orDash(identity.crosswalk.lastRunAt)} ${orDash(identity.crosswalk.status)}; conflicts planned around ${number(identity.crosswalk.conflicts)}`,
  ];
}

/** Pure. Sections in report order; lists cut at 25 lines with '… and N more'. */
export function renderQaReport(report: QaReport): string {
  return [
    `just qa: data-quality report at ${report.generatedAt} (schema version ${report.schemaVersion})`,
    ...section('CHECKS', checksSection(report)),
    ...section('TABLES', tablesSection(report)),
    ...section('INGEST RUNS', runsSection(report)),
    ...section('SESSIONS', sessionsSection(report)),
    ...section('ROSTER', rosterSection(report)),
    ...section('BILLS', billsSection(report)),
    ...section('DIGESTS', digestsSection(report)),
    ...section('VOTES', votesSection(report)),
    ...section('UNRESOLVED VOTERS', [
      ...ratesLines(report).filter((line) => line.includes('positions')),
      ...namesSection(report.unresolved.voters, 'votes'),
    ]),
    ...section('UNRESOLVED SPONSORS', [
      ...ratesLines(report).filter((line) => line.includes('sponsorships')),
      ...namesSection(report.unresolved.sponsors, 'bills'),
    ]),
    ...section('PRESIDING OFFICER', presidingOfficerSection(report)),
    ...section('VOTER CHAMBER', voterChamberSection(report)),
    ...section('OPEN FIRST TERM', openFirstTermSection(report)),
    ...section('REMOVALS', removalsSection(report)),
    ...section('IDENTITY', identitySection(report)),
    '',
  ].join('\n');
}
