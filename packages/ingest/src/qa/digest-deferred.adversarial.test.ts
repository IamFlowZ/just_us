/**
 * M2-13 tester: adversarial unit tests for the deferred-digest check and its rendering. Derived from the
 * acceptance criteria and design, not from the implementer's tests.
 */
import { describe, expect, it } from 'vitest';
import { evaluateQaChecks, hasFailingCheck } from './evaluate-qa-checks.js';
import { QA_REPORT_SCHEMA_VERSION, type QaDigestCoverage, type QaReport } from './qa-report.js';
import { renderQaReport } from './render-qa-report.js';
import { digestCoverage, healthySections } from './testing/qa-report-builders.js';

function digestCheck(digests: readonly QaDigestCoverage[]) {
  const checks = evaluateQaChecks({ ...healthySections(), digests });
  const found = checks.find((candidate) => candidate.id === 'indiana-digest-coverage');
  if (found === undefined) {
    throw new Error('no indiana-digest-coverage check');
  }
  return { found, checks };
}

function deferredCoverage(
  session: string,
  deferred: number,
  overrides: Partial<QaDigestCoverage> = {},
): QaDigestCoverage {
  const base = digestCoverage();
  return digestCoverage({
    session,
    sourceDigestDeferred: deferred,
    examples: {
      ...base.examples,
      sourceDigestDeferred: Array.from({ length: Math.min(deferred, 25) }, (_, i) => `HB ${i + 1}`),
    },
    ...overrides,
  });
}

const REMEDY_MARKER = 'upstream has a digest but no bill version yet';
const UPSTREAM_MARKER = 'upstream has no digest yet';

describe('indiana-digest-coverage with deferred bills (M2-13)', () => {
  it('warns (not fails) for deferred bills and names them', () => {
    const { found, checks } = digestCheck([deferredCoverage('2026', 2)]);
    expect(found.status).toBe('warn');
    expect(found.observed).toContain('2 with a digest upstream but no version yet (HB 1, HB 2)');
    expect(hasFailingCheck(checks)).toBe(false);
  });

  it('multi-session: one session not current fails overall, another with only deferred bills adds no deferred text', () => {
    const { found, checks } = digestCheck([
      digestCoverage({
        session: '2026',
        sourceDigestNotCurrent: 1,
        examples: { ...digestCoverage().examples, sourceDigestNotCurrent: ['SB 2'] },
      }),
      deferredCoverage('2027', 3),
    ]);
    expect(found.status).toBe('fail');
    expect(hasFailingCheck(checks)).toBe(true);
    expect(found.observed).toContain('2026: 1 with a digest upstream but none current (SB 2)');
    expect(found.observed).not.toContain('no version yet');
    expect(found.observed).not.toContain(REMEDY_MARKER);
  });

  it('several current digests fail even when deferred bills exist', () => {
    const { found } = digestCheck([
      deferredCoverage('2026', 1, {
        multipleCurrentDigests: 2,
        examples: { ...digestCoverage().examples, multipleCurrentDigests: ['HB 3', 'HB 4'] },
      }),
    ]);
    expect(found.status).toBe('fail');
  });

  it('the deferred remedy appears once with several warn causes across sessions', () => {
    const lowVehicle = digestCoverage({
      session: '2025',
      eligibleBills: 100,
      eligibleWithCurrentDigest: 10,
      examples: { ...digestCoverage().examples, nonVehicleWithoutSourceDigest: ['HB 9'] },
    });
    const { found } = digestCheck([
      lowVehicle,
      deferredCoverage('2026', 2),
      deferredCoverage('2027', 5),
    ]);
    expect(found.status).toBe('warn');
    const occurrences = (text: string, needle: string): number => text.split(needle).length - 1;
    expect(occurrences(found.observed, REMEDY_MARKER)).toBe(1);
    expect(occurrences(found.observed, UPSTREAM_MARKER)).toBe(1);
    expect(found.observed).toContain('2026: 2 with a digest upstream');
    expect(found.observed).toContain('2027: 5 with a digest upstream');
  });

  it('deferred-only warn carries the deferred remedy and not the upstream-digest remedy', () => {
    const { found } = digestCheck([deferredCoverage('2026', 1)]);
    expect(found.observed).toContain(REMEDY_MARKER);
    expect(found.observed).not.toContain(UPSTREAM_MARKER);
  });

  it('coverage sentence is byte-identical with 0, 1 and 30 deferred bills', () => {
    const summaryOf = (deferred: number): string => {
      const { found } = digestCheck([deferredCoverage('2026', deferred)]);
      const start = found.observed.indexOf('2026: 697 of 759');
      const end =
        found.observed.indexOf('resolutions 174 of 176') + 'resolutions 174 of 176'.length;
      return found.observed.slice(start, end);
    };
    const zero = summaryOf(0);
    expect(zero).toContain('(91.831%)');
    expect(summaryOf(1)).toBe(zero);
    expect(summaryOf(30)).toBe(zero);
  });

  it('a clean report stays a pass with the same observation as before the change', () => {
    const { found } = digestCheck([digestCoverage()]);
    expect(found.status).toBe('pass');
    expect(found.observed).not.toContain('deferred');
    expect(found.observed).not.toContain('no version yet');
  });
});

describe('deferred rendering and JSON shape (M2-13)', () => {
  function reportWith(digests: readonly QaDigestCoverage[]): QaReport {
    const sections = { ...healthySections(), digests };
    return { ...sections, checks: evaluateQaChecks(sections) };
  }

  it('builders default the new fields to zero and empty', () => {
    const built = digestCoverage();
    expect(built.sourceDigestDeferred).toBe(0);
    expect(built.examples.sourceDigestDeferred).toEqual([]);
  });

  it('schemaVersion stays 1 and the JSON carries the new keys', () => {
    expect(QA_REPORT_SCHEMA_VERSION).toBe(1);
    const parsed = JSON.parse(
      JSON.stringify(reportWith([deferredCoverage('2026', 2)])),
    ) as QaReport;
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.digests[0]?.sourceDigestDeferred).toBe(2);
    expect(parsed.digests[0]?.examples.sourceDigestDeferred).toEqual(['HB 1', 'HB 2']);
    expect(Object.keys(parsed.digests[0] ?? {})).toContain('sourceDigestNotCurrent');
  });

  it('text report keeps the digest table aligned with large counts', () => {
    const lines = renderQaReport(
      reportWith([
        deferredCoverage('2026', 1234567, {
          eligibleBills: 9999999,
          sourceDigestNotCurrent: 0,
        }),
      ]),
    ).split('\n');
    const header = lines.find((line) => line.includes('deferred') && line.includes('session'));
    const row = lines.find((line) => /^\s*2026\s+9,999,999/.test(line));
    expect(header).toBeDefined();
    expect(row).toBeDefined();
    expect(row).toContain('1,234,567');
    // Right-aligned columns: the header's 'deferred' ends at the same column as the row's count.
    const headerEnd = (header ?? '').indexOf('deferred') + 'deferred'.length;
    const rowEnd = (row ?? '').indexOf('1,234,567') + '1,234,567'.length;
    expect(rowEnd).toBe(headerEnd);
    expect((row ?? '').length).toBe((header ?? '').length);
  });

  it('lists 25 deferred identifiers at most in the text and omits the line when there are none', () => {
    const many = renderQaReport(reportWith([deferredCoverage('2026', 60)]));
    const line = many
      .split('\n')
      .find((candidate) => candidate.includes('deferred (no version yet):'));
    expect(line).toBeDefined();
    expect((line ?? '').split(',').length).toBeLessThanOrEqual(25);
    const none = renderQaReport(reportWith([digestCoverage()]));
    expect(none).not.toContain('deferred (no version yet):');
  });
});
