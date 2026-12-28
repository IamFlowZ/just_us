import { subscribers } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { createLogger, systemClock } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { createFakePostmarkApi } from '../testing/fake-postmark-api.js';
import { insertTestSend, insertTestSubscriber, readSend } from '../testing/subscriber-rows.js';
import { type MailCommandDependencies, runMailCommand } from './run-mail-command.js';

const EMAIL = 'resident@example.invalid';

describe('runMailCommand', () => {
  const testDatabase = useTestDatabase();

  function harness(changes: Partial<MailCommandDependencies> = {}) {
    const output: string[] = [];
    const deps: MailCommandDependencies = {
      db: testDatabase.db,
      api: createFakePostmarkApi(),
      isMessageSearchVerified: false,
      clock: systemClock,
      logger: createLogger({
        level: 'trace',
        destination: { write: (line: string): void => void output.push(line) },
      }),
      readAddressLine: () => Promise.reject(new Error('not asked for')),
      writeLine: (line) => void output.push(line),
      ...changes,
    };
    return { deps, output };
  }

  it('reconcile: 0 when clean, 3 with findings, and no address in the output', async () => {
    await insertTestSubscriber(testDatabase.db, { email: EMAIL });
    const clean = harness({
      api: createFakePostmarkApi({
        suppressions: [
          { stream: 'broadcast', email: EMAIL, reason: 'HardBounce', createdAt: new Date() },
        ],
      }),
    });
    expect(await runMailCommand('sends-reconcile', clean.deps)).toBe(0);
    const tracking = harness({ api: createFakePostmarkApi({ trackOpens: true }) });
    expect(await runMailCommand('sends-reconcile', tracking.deps)).toBe(3);
    expect(tracking.output.join('')).toContain('tracking-on');
    expect([...clean.output, ...tracking.output].join('')).not.toContain(EMAIL);
  });

  it('reconcile passes on whether the message search is verified', async () => {
    const twoHoursAgo = new Date(systemClock.now() - 2 * 3_600_000);
    const sendId = await insertTestSend(
      testDatabase.db,
      await insertTestSubscriber(testDatabase.db),
      { status: 'unknown', queuedAt: twoHoursAgo },
    );
    const unverified = harness();
    expect(await runMailCommand('sends-reconcile', unverified.deps)).toBe(3);
    expect(unverified.output.join('')).toContain('sends-not-found');
    expect((await readSend(testDatabase.db, sendId)).status).toBe('unknown');
    const verified = harness({ isMessageSearchVerified: true });
    expect(await runMailCommand('sends-reconcile', verified.deps)).toBe(3);
    expect((await readSend(testDatabase.db, sendId)).status).toBe('failed');
  });

  it('reconcile without a token does nothing and succeeds', async () => {
    const { deps, output } = harness({ api: null });
    expect(await runMailCommand('sends-reconcile', deps)).toBe(0);
    expect(output.join('')).toContain('mail is not configured');
  });

  it('purge prints counts', async () => {
    const { deps, output } = harness();
    expect(await runMailCommand('subscriber-purge', deps)).toBe(0);
    expect(output.join('')).toContain('"subscribersDeleted":0');
  });

  it('delete answers in fixed words and never repeats the address', async () => {
    await insertTestSubscriber(testDatabase.db, { email: EMAIL });
    const { deps, output } = harness({ readAddressLine: async () => ` ${EMAIL} ` });
    expect(await runMailCommand('subscriber-delete', deps)).toBe(0);
    expect(await runMailCommand('subscriber-delete', deps)).toBe(0);
    expect(output).toEqual(['deleted', 'no such subscriber']);
    expect(await testDatabase.db.select().from(subscribers)).toEqual([]);
  });

  it('delete refuses a line that is not one address', async () => {
    const { deps, output } = harness({ readAddressLine: async () => `${EMAIL} extra` });
    expect(await runMailCommand('subscriber-delete', deps)).toBe(2);
    expect(output.join('')).not.toContain(EMAIL);
  });
});
