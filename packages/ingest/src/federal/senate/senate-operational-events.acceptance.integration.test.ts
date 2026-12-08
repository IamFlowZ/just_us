import {
  createOperationalEventHook,
  createRecordingOperationalEventSink,
  OPERATIONAL_EVENT_LOG_MESSAGE,
  type OperationalEvent,
} from '@just-us/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { insertFederalLegislators } from './testing/database-fixtures.js';
import {
  DAY_MS,
  emptyMenuServedAt,
  HOUR_MS,
  MENU_119_2,
  menuServedAt,
  useStepHarness,
} from './testing/step-harness.js';

/**
 * M1-12 AC8, tester's view of the Senate session as an emitter: kinds and severities, the shape
 * of what reaches the sink, address scrubbing on the way through, and what a throwing sink does
 * to the run row.
 */
const ADDRESS = '200 W Washington St, Indianapolis, IN 46204';
const SCOPE = 'senate:votes:119-2';
const LATER_MENU = new Date('2026-10-03T00:00:00Z');

/** A menu URL that "redirects" to a page whose location embeds a resident-style address. */
const REDIRECT_WITH_ADDRESS = new Map([
  [
    MENU_119_2,
    () =>
      Promise.resolve(
        new Response('moved', {
          status: 302,
          headers: {
            location: `https://www.senate.gov/not_found.htm?address=${ADDRESS}&session=2`,
            'content-type': 'text/html',
          },
        }),
      ),
  ],
]);

function recordingHook(clock: { readonly now: () => number }) {
  const recorder = createRecordingOperationalEventSink();
  return { recorder, hook: createOperationalEventHook({ clock, sinks: [recorder.sink] }) };
}

function everything(events: readonly OperationalEvent[]): string {
  return JSON.stringify(events);
}

describe('the Senate session as an operational-event emitter (M1-12 AC8)', () => {
  const step = useStepHarness();

  beforeEach(async () => {
    await insertFederalLegislators(step.database.db);
  });

  it('a refused (empty) menu: one warning, the stable kind/source/subject, the scope and a plain-data context', async () => {
    await step.run();
    step.clock().advanceBy(7 * DAY_MS);
    const { recorder, hook } = recordingHook(step.clock());
    await step.run({}, new Map([[MENU_119_2, emptyMenuServedAt(LATER_MENU)]]), hook);
    const [event, ...rest] = recorder.events();
    expect(rest).toEqual([]);
    expect(event).toMatchObject({
      kind: 'menu-lost-votes',
      severity: 'warning',
      source: 'senate.gov',
      subject: 'menu 119-2',
      occurredAt: new Date(step.clock().now()).toISOString(),
    });
    expect(event?.summary).toContain('empty-menu');
    expect(event?.context).toMatchObject({ scope: SCOPE, reason: 'empty-menu' });
    // Plain data all the way down: it survives a JSON round trip unchanged.
    expect(JSON.parse(JSON.stringify(event))).toEqual(event);
  });

  it('a missing menu with stored votes: one critical menu-unavailable event stamped after the failed row is written', async () => {
    await step.run();
    step.clock().advanceBy(HOUR_MS);
    const { recorder, hook } = recordingHook(step.clock());
    const run = await step.run({}, REDIRECT_WITH_ADDRESS, hook);
    expect(run.outcome.votes.status).toBe('failed');
    const events = recorder.events();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: 'menu-unavailable',
      severity: 'critical',
      source: 'senate.gov',
      subject: 'menu 119-2',
    });
    const rows = await step.sessionRuns(SCOPE);
    expect(rows.at(-1)?.status).toBe('failed');
  });

  it('the address inside a redirect Location never reaches an event, in the summary or the context', async () => {
    await step.run();
    step.clock().advanceBy(HOUR_MS);
    const { recorder, hook } = recordingHook(step.clock());
    await step.run({}, REDIRECT_WITH_ADDRESS, hook);
    const text = everything(recorder.events());
    expect(text).not.toContain('Washington');
    expect(text).not.toContain('46204');
    expect(text).not.toContain(ADDRESS);
  });

  it('the same leak check holds on the default logging path (the whole log capture, not just the event)', async () => {
    await step.run();
    step.clock().advanceBy(HOUR_MS);
    const run = await step.run({}, REDIRECT_WITH_ADDRESS);
    const lines = run.logs.filter((line) => line.msg === OPERATIONAL_EVENT_LOG_MESSAGE);
    expect(lines).toHaveLength(1);
    expect(JSON.stringify(lines)).not.toContain('Washington');
    expect(JSON.stringify(lines)).not.toContain('46204');
    expect(lines[0]).toMatchObject({
      level: 50,
      operationalEvent: { kind: 'menu-unavailable', context: { scope: SCOPE } },
    });
  });

  it('the default hook logs a refusal at warn (40) with the scope in the event context', async () => {
    await step.run();
    step.clock().advanceBy(7 * DAY_MS);
    const refused = await step.run({}, new Map([[MENU_119_2, emptyMenuServedAt(LATER_MENU)]]));
    const lines = refused.logs.filter((line) => line.msg === OPERATIONAL_EVENT_LOG_MESSAGE);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: 40,
      operationalEvent: {
        kind: 'menu-lost-votes',
        severity: 'warning',
        context: { scope: SCOPE },
      },
    });
  });

  it('a healthy re-run, a first run, and an unchanged menu emit nothing', async () => {
    const { recorder, hook } = recordingHook(step.clock());
    await step.run({}, new Map(), hook);
    step.clock().advanceBy(HOUR_MS);
    await step.run({}, new Map(), hook);
    step.clock().advanceBy(DAY_MS);
    await step.run({}, new Map([[MENU_119_2, menuServedAt(LATER_MENU)]]), hook);
    expect(recorder.events()).toEqual([]);
  });

  it('a transport failure (HTTP 500 menu) is a run failure but not an alerting invariant: no event', async () => {
    await step.run();
    step.clock().advanceBy(HOUR_MS);
    const { recorder, hook } = recordingHook(step.clock());
    const failing = new Map([
      [
        MENU_119_2,
        () =>
          Promise.resolve(
            new Response('boom', { status: 500, headers: { 'content-type': 'text/plain' } }),
          ),
      ],
    ]);
    const run = await step.run({}, failing, hook);
    expect(run.outcome.votes.status).toBe('failed');
    expect(recorder.events()).toEqual([]);
  });

  it('a sink that throws while a menu-unavailable outage is announced surfaces the sink bug, but the row was already written failed', async () => {
    await step.run();
    step.clock().advanceBy(HOUR_MS);
    const bug = new Error('sink bug');
    const hook = createOperationalEventHook({
      clock: step.clock(),
      sinks: [
        () => {
          throw bug;
        },
      ],
    });
    await expect(step.run({}, REDIRECT_WITH_ADDRESS, hook)).rejects.toThrow(bug);
    const rows = await step.sessionRuns(SCOPE);
    expect(rows.map((row) => row.status)).not.toContain('running');
    expect(rows.at(-1)?.status).toBe('failed');
  });

  it('a sink that throws while a refusal is announced never leaves the row running', async () => {
    await step.run();
    step.clock().advanceBy(7 * DAY_MS);
    const hook = createOperationalEventHook({
      clock: step.clock(),
      sinks: [
        () => {
          throw new Error('sink bug');
        },
      ],
    });
    await step.run({}, new Map([[MENU_119_2, emptyMenuServedAt(LATER_MENU)]]), hook).then(
      () => undefined,
      () => undefined,
    );
    const rows = await step.sessionRuns(SCOPE);
    expect(rows.map((row) => row.status)).not.toContain('running');
  });
});
