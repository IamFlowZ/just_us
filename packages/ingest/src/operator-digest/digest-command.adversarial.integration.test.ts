/** Tester's end-to-end run of `ingest digest` over hostile database rows and journal lines (M2-26). */
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ingestRuns, pageViewLogFiles, pageViewsDaily } from '@just-us/db';
import { envSchema, instantClock } from '@just-us/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runDigestCommand } from '../commands/digest.js';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { DIGEST_CAPTURES } from './captures.js';
import { fixtureCaptures, journalLine } from './testing/digest-fixtures.js';

const database = useIsolatedTestDatabase();
const RELEASE = '20261227T090008Z-6ab14a7';
const FAKE_KEY = 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7d';
const ADDRESS = '1 Nonexistent Fixture Way, Nowhere, IN 46999';
let scratch = '';

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'digest-adversarial-'));
  const release = join(scratch, 'site', 'releases', RELEASE);
  await mkdir(join(release, 'client'), { recursive: true });
  await mkdir(join(scratch, 'in'));
  await mkdir(join(scratch, 'out'));
  await writeFile(join(release, 'client', 'index.html'), '');
  await writeFile(
    join(release, 'release.json'),
    JSON.stringify({ releaseName: RELEASE, builtAt: '2026-12-27T09:00:08.000Z', htmlPageCount: 1 }),
  );
  await symlink(join('releases', RELEASE), join(scratch, 'site', 'current'));
});
afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

async function render(
  captures: Readonly<Record<string, string>> = fixtureCaptures(),
): Promise<{ readonly status: number; readonly body: string }> {
  for (const [name, content] of Object.entries(captures)) {
    await writeFile(join(scratch, 'in', name), content);
  }
  const status = await runDigestCommand(
    { input: join(scratch, 'in'), output: join(scratch, 'out') },
    [],
    {
      loadEnv: () =>
        envSchema.parse({ DATABASE_URL: database.connectionString, LOG_LEVEL: 'silent' }),
      siteEnvironment: { JUST_US_SITE_ROOT: join(scratch, 'site') },
      clock: instantClock(Date.parse('2026-12-28T12:00:00.000Z')),
    },
  );
  return { status, body: await readFile(join(scratch, 'out', 'digest.txt'), 'utf8') };
}

const failedRun = (error: string) => ({
  source: 'congress_gov' as const,
  scope: 'federal:bills:119',
  startedAt: new Date('2026-12-23T12:00:00.000Z'),
  finishedAt: new Date('2026-12-23T12:05:00.000Z'),
  status: 'failed' as const,
  error,
  counts: {},
});

describe('ingest digest over hostile data', () => {
  it('prints nothing address-shaped, no IP, key or e-mail, in ASCII and 80 columns', async () => {
    await database.db
      .insert(ingestRuns)
      .values(
        failedRun(
          `GET https://example.com/?api_key=${FAKE_KEY} from 203.0.113.7 for ${ADDRESS} by someone@example.com`,
        ),
      );
    await database.db.insert(pageViewsDaily).values(
      [
        { pageType: 'bill' as const, pagePath: '/1-nonexistent-fixture-way' },
        { pageType: 'home' as const, pagePath: '/', referrerHost: '203.0.113.7' },
        { pageType: 'home' as const, pagePath: '/', referrerHost: '1-nonexistent-way.example' },
        { pageType: 'home' as const, pagePath: '/', referrerHost: `${FAKE_KEY}.example.com` },
      ].map((row) => ({
        day: '2026-12-22',
        statusClass: '2xx' as const,
        referrerHost: '',
        viewCount: 123_456,
        ...row,
      })),
    );
    await database.db
      .insert(pageViewLogFiles)
      .values({ fileName: 'access-2026-12-28T00-00-00.000-time.log', lineCount: 1 });
    const captures = fixtureCaptures();
    const { status, body } = await render({
      ...captures,
      [DIGEST_CAPTURES.lookups]: journalLine(
        { msg: 'address lookup request finished', outcome: ADDRESS, err: ADDRESS },
        '2026-12-23T12:00:00Z',
      ),
      [DIGEST_CAPTURES.failedUnits]: `${ADDRESS} loaded failed failed\n`,
    });
    expect(status).toBe(0);
    for (const forbidden of [/nonexistent/i, /46999/, /203\.0\.113/, /aB3dE5/i, /someone/]) {
      expect(body).not.toMatch(forbidden);
    }
    expect(body).toMatch(/^[\n -~]*$/);
    expect(Math.max(...body.split('\n').map((line) => line.length))).toBeLessThanOrEqual(80);
  });

  // DEFECT (minor, design §3.4 "Ingest `error` text: not printed at all"): QA's latest-runs-succeeded
  // detail quotes the run's error, and the digest prints that detail.
  it('never prints the text of an ingest error', async () => {
    await database.db.insert(ingestRuns).values(failedRun('upstream body says zebra-marker'));
    const { body } = await render();
    expect(body).toContain('latest-runs-succeeded');
    expect(body).not.toContain('zebra-marker');
  });

  it('gives the same text on a second run', async () => {
    const first = await render();
    const second = await render();
    expect(second.body).toBe(first.body);
    expect(first.body).not.toContain('[removed]');
  });

  it('still writes a digest when every capture but the window failed, and exits 4', async () => {
    const window = fixtureCaptures()[DIGEST_CAPTURES.window];
    const { status, body } = await render({ [DIGEST_CAPTURES.window]: window });
    expect(status).toBe(4);
    for (const heading of ['LOOKUPS', 'RELEASES', 'DUMPS', 'BOX', 'ALERTS']) {
      expect(body).toContain(heading);
    }
    expect(body).toContain('Not available');
  });
});
