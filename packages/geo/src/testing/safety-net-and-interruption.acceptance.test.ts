import { unwrapOrThrow } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { parseAddressInput } from '../address-input.js';
import { parseLookupArguments } from '../command/lookup-arguments.js';
import { LOOKUP_EXIT_CODES } from '../command/lookup-exit-codes.js';
import { renderArgumentsProblemText } from '../command/render-lookup-report.js';
import { runLookupCommand } from '../command/run-lookup-command.js';
import { LookupInterruptedError } from '../errors.js';
import { MAX_RECENT_ACTIVITY_LIMIT } from '../lookup/recent-activity.js';
import { hangUntilAborted, scriptedFetch } from './fake-fetch.js';
import { planFixtureCommit } from './fixture-commit-plan.js';
import { createLookupCommandHarness, findSafetyNetChanges } from './lookup-command-harness.js';
import { untouchableDatabase } from './untouchable-database.js';

/** Independent acceptance tests for M1-11's geo items (tester). Addresses are invented. */

const line = (record: Record<string, unknown>): string =>
  JSON.stringify({ level: 30, time: '2026-12-21T00:00:00.000Z', ...record });

describe('findSafetyNetChanges (adversarial)', () => {
  it('reports nothing for an ordinary line', () => {
    expect(findSafetyNetChanges([line({ msg: 'fetched 3 bills', count: 3 })])).toEqual([]);
  });

  it('passes a pino line with duplicate keys, which are collapsed without redaction', () => {
    expect(findSafetyNetChanges(['{"level":30,"msg":"ok","a":1,"a":2}'])).toEqual([]);
  });

  it('passes integer-like keys that re-serialisation reorders', () => {
    expect(findSafetyNetChanges(['{"level":30,"msg":"ok","2":1,"1":2}'])).toEqual([]);
  });

  it('passes a value that already holds the placeholder or a stray "[redacted"', () => {
    expect(
      findSafetyNetChanges([
        line({
          msg: 'value [redacted-address] kept',
          note: '[redacted',
          other: '[redacted-depth-limit]',
        }),
      ]),
    ).toEqual([]);
  });

  it('reports a value the net would scrub, with its line index and never the value', () => {
    const changes = findSafetyNetChanges([
      line({ msg: 'fine' }),
      line({ msg: 'at 200 W Washington St, Indianapolis, IN 46204' }),
    ]);
    expect(changes).toEqual([{ lineIndex: 1, kind: 'value-scrubbed' }]);
    expect(JSON.stringify(changes)).not.toMatch(/Washington|46204/);
  });

  it('reports location keys at every depth, including inside arrays', () => {
    expect(
      findSafetyNetChanges([line({ msg: 'x', outer: { rows: [{ homeZip5: '1' }, { fine: 1 }] } })]),
    ).toEqual([{ lineIndex: 0, kind: 'location-key', keyPath: 'outer.rows[0].homeZip5' }]);
  });

  it('reports a key that is itself address-shaped', () => {
    const changes = findSafetyNetChanges([line({ msg: 'x', '10 Main St, Carmel, IN 46032': 1 })]);
    expect(changes).toEqual([
      { lineIndex: 0, kind: 'address-shaped-key', keyPath: '10 Main St, Carmel, IN 46032' },
    ]);
  });

  it('does not report a location key as value-scrubbed twice, and keeps ordinary keys quiet', () => {
    const changes = findSafetyNetChanges([
      line({ msg: 'x', plat: 'p', template: 't', format: 'f' }),
    ]);
    expect(changes).toEqual([]);
  });

  it('throws on a line that is not JSON rather than skipping it', () => {
    expect(() => findSafetyNetChanges(['not json'])).toThrow();
  });
});

describe('planFixtureCommit', () => {
  it('copies when there are no problems', () => {
    expect(planFixtureCommit([], '/tmp/x')).toEqual({ action: 'copy' });
  });
  it('keeps the temp directory and names it when any problem exists', () => {
    const plan = planFixtureCommit(['one', 'two'], '/tmp/recorded-123');
    expect(plan.action).toBe('keep-temp');
    if (plan.action === 'keep-temp') {
      expect(plan.message).toContain('/tmp/recorded-123');
      expect(plan.message).toContain('one');
      expect(plan.message).toContain('two');
      expect(plan.message).toContain('untouched');
    }
  });
});

describe('--limit message and bound', () => {
  it('names MAX_RECENT_ACTIVITY_LIMIT and rejects one above it', () => {
    const above = parseLookupArguments([
      '--limit',
      String(MAX_RECENT_ACTIVITY_LIMIT + 1),
      '1 Main St',
    ]);
    expect(above.ok).toBe(false);
    const at = parseLookupArguments(['--limit', String(MAX_RECENT_ACTIVITY_LIMIT), '1 Main St']);
    expect(at.ok).toBe(true);
    if (above.ok || above.error.kind !== 'usage') {
      throw new Error('expected a usage problem');
    }
    expect(renderArgumentsProblemText(above.error)).toContain(
      `from 0 to ${MAX_RECENT_ACTIVITY_LIMIT}.`,
    );
  });
});

describe('Ctrl-C handling', () => {
  it('exits 130 for a signal already aborted, with --json, writing nothing to stdout', async () => {
    const harness = createLookupCommandHarness({
      fetch: scriptedFetch([hangUntilAborted()]).fetch,
      db: untouchableDatabase(),
      now: Date.parse('2026-12-21T15:00:00Z'),
    });
    const interruption = new AbortController();
    interruption.abort();
    const address = unwrapOrThrow(
      parseAddressInput('200 W Washington St, Indianapolis, IN 46204'),
      (p) => new Error(p.reason),
    );
    const exit = await runLookupCommand(
      harness.dependencies,
      { address, json: true, limit: 0 },
      interruption.signal,
    );
    expect(exit).toBe(LOOKUP_EXIT_CODES.interrupted);
    expect(harness.output.stdout()).toBe('');
    expect(findSafetyNetChanges(harness.output.logLines())).toEqual([]);
  });

  it('LookupInterruptedError carries its phase and a stable code', () => {
    const error = new LookupInterruptedError('after-recent-activity');
    expect(error.code).toBe('GEO_LOOKUP_INTERRUPTED');
    expect(error.phase).toBe('after-recent-activity');
    expect(error.message).toBe('Lookup interrupted after-recent-activity.');
  });
});
