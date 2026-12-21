import { describe, expect, it, vi } from 'vitest';
import { OPENSTATES_PEOPLE_DEFAULT_COMMIT } from '../indiana/client/people-repo-dtos.js';
import {
  formatTermHistoryReport,
  type IndianaTermHistoryReport,
  type IndianaTermHistoryRunCounts,
  type TermHistoryChangeLine,
} from '../indiana/command/term-history-report.js';
import {
  runIndianaTermHistoryCommand,
  TERM_HISTORY_EXIT_CODES,
  termHistoryOptionsSchema,
} from './indiana-term-history.js';

describe('termHistoryOptionsSchema', () => {
  it('defaults the commit to the pinned one', () => {
    expect(termHistoryOptionsSchema.parse({})).toEqual({
      commit: OPENSTATES_PEOPLE_DEFAULT_COMMIT,
    });
    expect(termHistoryOptionsSchema.parse({ dryRun: true })).toMatchObject({ dryRun: true });
  });

  it('accepts a full lowercase SHA (trimmed) and refuses short, upper-case or non-hex ones', () => {
    const sha = 'a'.repeat(40);
    expect(termHistoryOptionsSchema.parse({ commit: ` ${sha} ` }).commit).toBe(sha);
    for (const commit of ['d69af5a3', 'A'.repeat(40), `${'g'.repeat(40)}`, `${sha}0`]) {
      expect(termHistoryOptionsSchema.safeParse({ commit }).success).toBe(false);
    }
  });

  it('refuses unknown options', () => {
    expect(termHistoryOptionsSchema.safeParse({ since: '2026-01-01' }).success).toBe(false);
  });
});

describe('runIndianaTermHistoryCommand: usage errors exit 2 before env or I/O', () => {
  const neverLoadEnv = () => {
    throw new Error('env must not be read on a usage error');
  };

  it.each([
    [{ commit: 'd69af5a3' }],
    [{ since: '2026-01-01' }],
    [{ unexpectedArguments: ['extra'] }],
  ])('%j', async (options) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(await runIndianaTermHistoryCommand(options, { loadEnv: neverLoadEnv })).toBe(
        TERM_HISTORY_EXIT_CODES.invalidUsage,
      );
      expect(errors.mock.calls.flat().join('\n')).toContain('usage: ingest indiana-term-history');
    } finally {
      errors.mockRestore();
    }
  });
});

const COUNTS: IndianaTermHistoryRunCounts = {
  fetched: 187,
  inserted: 0,
  updated: 0,
  unchanged: 39,
  restored: 0,
  removed: 0,
  skipped: 188,
  failed: 0,
  filesListed: 375,
  startsConfirmed: 37,
  startsRedated: 148,
  startsUnpublished: 1,
  endsPublished: 0,
  endsLaterThanObserved: 36,
  termsWithoutPublishedRole: 1,
  termsAmbiguous: 0,
  legislatorsWithoutTerms: 1,
  legislatorsMissingFromSource: 0,
  sourceCommit: OPENSTATES_PEOPLE_DEFAULT_COMMIT,
};

function line(overrides: Partial<TermHistoryChangeLine>): TermHistoryChangeLine {
  return {
    slug: 'mark-genda',
    chamber: 'house',
    districtCode: 'IN-HD-41',
    write: 'redate',
    startOutcome: 'redated',
    endOutcome: 'open',
    storedStartOn: '2025-11-18',
    nextStartOn: '2022-11-09',
    nextStartSource: 'published',
    storedEndOn: null,
    nextEndOn: null,
    refusedEndOn: null,
    ...overrides,
  };
}

const REPORT: IndianaTermHistoryReport = {
  dryRun: true,
  commit: OPENSTATES_PEOPLE_DEFAULT_COMMIT,
  runId: null,
  counts: COUNTS,
  filesListedByDirectory: { 'data/in/legislature': 150, 'data/in/retired': 225 },
  changes: [
    line({}),
    line({
      slug: 'nick-mckinley',
      chamber: 'senate',
      districtCode: 'IN-SD-17',
      nextStartOn: '2026-02-09',
      endOutcome: 'later-than-observed',
      storedEndOn: '2026-11-03',
      nextEndOn: '2026-11-03',
      refusedEndOn: '2026-12-16',
    }),
    line({
      slug: 'michelle-davis',
      districtCode: 'IN-HD-58',
      write: 'none',
      startOutcome: 'no-published-role',
      endOutcome: 'no-published-role',
      nextStartOn: '2025-11-18',
      nextStartSource: 'derived',
      storedEndOn: '2026-11-03',
      nextEndOn: '2026-11-03',
    }),
    line({
      slug: 'greg-walker',
      chamber: 'senate',
      districtCode: 'IN-SD-41',
      write: 'none',
      startOutcome: 'unpublished',
      endOutcome: 'later-than-observed',
      nextStartOn: '2025-11-18',
      nextStartSource: 'derived',
      storedEndOn: '2026-11-03',
      nextEndOn: '2026-11-03',
      refusedEndOn: '2026-12-16',
    }),
    line({
      slug: 'andy-zay',
      chamber: 'senate',
      districtCode: 'IN-SD-17',
      write: 'update',
      startOutcome: 'confirmed',
      endOutcome: 'published',
      storedStartOn: '2016-12-20',
      nextStartOn: '2016-12-20',
      storedEndOn: '2026-11-03',
      nextEndOn: '2026-01-28',
    }),
  ],
  conflicts: [{ slug: 'some-one', conflict: 'overlap', detail: 'the terms would become …' }],
  legislatorsWithoutTerms: ['andy-zay'],
};

describe('formatTermHistoryReport', () => {
  it('prints the header, one aligned line per change and conflict, the summary, and the dry-run note', () => {
    expect(formatTermHistoryReport(REPORT)).toEqual([
      'indiana-term-history: openstates/people@d69af5a3 — 375 files listed (150 legislature, 225 retired), 187 fetched, 188 skipped',
      '  re-date  house   IN-HD-41   mark-genda      start 2025-11-18 → 2022-11-09 (published)',
      '  re-date  senate  IN-SD-17   nick-mckinley   start 2025-11-18 → 2026-02-09 (published); end 2026-11-03 kept (published 2026-12-16 is later than observed)',
      '  keep     house   IN-HD-58   michelle-davis  start 2025-11-18 derived (no published role)',
      '  keep     senate  IN-SD-41   greg-walker     start 2025-11-18 derived (role has no start_date); end 2026-11-03 kept (published 2026-12-16 is later than observed)',
      '  update   senate  IN-SD-17   andy-zay        start 2016-12-20 confirmed (published); end 2026-11-03 → 2026-01-28 (published)',
      '  conflict  some-one: overlap: the terms would become … (nothing written)',
      'summary: 148 re-dated, 37 confirmed, 1 unpublished start, 1 without a published role, 0 ambiguous, 1 conflict;',
      '         ends: 0 published, 36 later than observed (kept derived); 1 legislator without terms (andy-zay)',
      '(dry run: nothing written)',
    ]);
  });

  it('a real run ends with the write counts; failures and missing legislators are named', () => {
    const lines = formatTermHistoryReport({
      ...REPORT,
      dryRun: false,
      runId: 'run-1',
      changes: [],
      conflicts: [],
      legislatorsWithoutTerms: [],
      counts: {
        ...COUNTS,
        inserted: 148,
        updated: 37,
        removed: 148,
        failed: 2,
        legislatorsWithoutTerms: 0,
        legislatorsMissingFromSource: 3,
      },
    });
    expect(lines[0]).toContain('188 skipped, 2 failed');
    expect(lines.at(-2)).toBe(
      '         ends: 0 published, 36 later than observed (kept derived); 0 legislators without terms; 3 legislators missing from the source',
    );
    expect(lines.at(-1)).toBe(
      'writes: 148 inserted, 0 restored, 37 updated, 148 removed, 39 unchanged',
    );
  });
});
