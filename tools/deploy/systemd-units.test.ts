import { describe, expect, it } from 'vitest';
import {
  listRepositoryDirectory,
  parseUnitFile,
  readRepositoryFile,
  type UnitFile,
  unitValues,
  variableReference,
} from './deploy-files.js';

const UNIT_DIRECTORY = 'deploy/systemd';
const files = listRepositoryDirectory(UNIT_DIRECTORY);
const unit = (name: string): UnitFile =>
  parseUnitFile(readRepositoryFile(`${UNIT_DIRECTORY}/${name}`));
const timers = files.filter((name) => name.endsWith('.timer'));
const timedServices = timers.map((name) => name.replace(/\.timer$/, '.service'));
const binScripts = new Set(listRepositoryDirectory('deploy/bin'));
const INDIANAPOLIS = 'America/Indiana/Indianapolis';

describe('systemd units (M2-10 §7.4)', () => {
  it('has the nine approved timers', () => {
    expect(timers).toEqual([
      'just-us-digest.timer',
      'just-us-dump.timer',
      'just-us-fold-page-views.timer',
      'just-us-ingest-federal.timer',
      'just-us-ingest-indiana-full.timer',
      'just-us-ingest-indiana.timer',
      'just-us-qa.timer',
      'just-us-site-release.timer',
      'just-us-subscribers.timer',
    ]);
  });

  it.each(timers)('%s has a service and is Persistent', (timer) => {
    expect(files).toContain(timer.replace(/\.timer$/, '.service'));
    expect(unitValues(unit(timer), 'Timer', 'Persistent')).toEqual(['true']);
    expect(unitValues(unit(timer), 'Install', 'WantedBy')).toEqual(['timers.target']);
  });

  it.each(timedServices)('%s: oneshot, host.env, docker, OnFailure, stop timeout', (service) => {
    const parsed = unit(service);
    expect(unitValues(parsed, 'Service', 'Type')).toEqual(['oneshot']);
    expect(unitValues(parsed, 'Service', 'EnvironmentFile')).toEqual(['/etc/just-us/host.env']);
    expect(unitValues(parsed, 'Unit', 'Requires')).toEqual(['docker.service']);
    expect(unitValues(parsed, 'Unit', 'After')[0]).toContain('docker.service');
    expect(unitValues(parsed, 'Unit', 'OnFailure')).toEqual(['just-us-unit-failed@%n.service']);
    expect(unitValues(parsed, 'Service', 'TimeoutStopSec')).toEqual(['90']);
    expect(unitValues(parsed, 'Service', 'Restart')).toEqual([]);
  });

  it('the three ingest services chain the site release on success', () => {
    for (const service of ['ingest-federal', 'ingest-indiana', 'ingest-indiana-full']) {
      expect(unitValues(unit(`just-us-${service}.service`), 'Unit', 'OnSuccess')).toEqual([
        'just-us-site-release.service',
      ]);
    }
    expect(unitValues(unit('just-us-qa.service'), 'Unit', 'OnSuccess')).toEqual([]);
  });

  it('only federal treats exit 3 as success', () => {
    for (const service of timedServices) {
      expect(unitValues(unit(service), 'Service', 'SuccessExitStatus')).toEqual(
        service === 'just-us-ingest-federal.service' ? ['3'] : [],
      );
    }
  });

  it('just-us-deploy enables every timer', () => {
    const deploy = readRepositoryFile('deploy/bin/just-us-deploy');
    const enabled = /readonly TIMERS=\(([^)]*)\)/.exec(deploy)?.[1]?.trim().split(/\s+/) ?? [];
    expect(enabled.toSorted()).toEqual(timers);
  });

  it('schedules: federal hourly and the page-view fold in UTC, the rest in Indianapolis time', () => {
    const calendar = (timer: string) => unitValues(unit(timer), 'Timer', 'OnCalendar')[0];
    expect(calendar('just-us-ingest-federal.timer')).toBe('*-*-* *:17:00 UTC');
    expect(calendar('just-us-ingest-indiana.timer')).toBe(`*-*-* 06:30:00 ${INDIANAPOLIS}`);
    expect(calendar('just-us-ingest-indiana-full.timer')).toBe(
      `Sun *-*-* 05:00:00 ${INDIANAPOLIS}`,
    );
    expect(calendar('just-us-qa.timer')).toBe(`*-*-* 08:00:00 ${INDIANAPOLIS}`);
    expect(calendar('just-us-site-release.timer')).toBe(`*-*-* 04:00:00 ${INDIANAPOLIS}`);
    // After Caddy's roll at 00:00 UTC, so a file holds one whole UTC day (M2-25).
    expect(calendar('just-us-fold-page-views.timer')).toBe('*-*-* 00:20:00 UTC');
    expect(readRepositoryFile('deploy/caddy/Caddyfile')).toMatch(/^\s*roll_at 00:00$/m);
    // After Sunday's page views are folded and Monday's dump (M2-26).
    expect(calendar('just-us-digest.timer')).toBe(`Mon *-*-* 07:00:00 ${INDIANAPOLIS}`);
    expect(calendar('just-us-dump.timer')).toBe(`*-*-* 03:15:00 ${INDIANAPOLIS}`);
    expect(calendar('just-us-subscribers.timer')).toBe(`*-*-* 03:30:00 ${INDIANAPOLIS}`);
  });

  it('the subscriber job purges before it asks Postmark anything (M4-02)', () => {
    expect(unitValues(unit('just-us-subscribers.service'), 'Service', 'ExecStart')).toEqual([
      '/srv/just-us/bin/just-us-job subscriber-purge',
      '/srv/just-us/bin/just-us-job sends-reconcile',
    ]);
  });

  it('federal uses the shared-key rate from host.env and hydrates with the default budget (M2-18)', () => {
    expect(unitValues(unit('just-us-ingest-federal.service'), 'Service', 'ExecStart')).toEqual([
      '/srv/just-us/bin/just-us-job ingest federal --rate ' +
        variableReference('FEDERAL_RATE') +
        ' --hydrate',
    ]);
    expect(readRepositoryFile('deploy/inputs.env')).toMatch(/^FEDERAL_RATE=2000$/m);
  });

  it.each(files.filter((name) => name.endsWith('.service')))(
    '%s: ExecStart names a deploy/bin script or a system tool',
    (service) => {
      for (const command of unitValues(unit(service), 'Service', 'ExecStart')) {
        const program = command.split(' ')[0] ?? '';
        if (program.startsWith('/srv/just-us/bin/')) {
          expect(binScripts.has(program.slice('/srv/just-us/bin/'.length))).toBe(true);
        } else {
          expect(program).toBe('/bin/sh');
        }
      }
    },
  );

  it('the IMDS guard rejects every uid but root, idempotently, before docker starts', () => {
    const guard = unit('just-us-imds-guard.service');
    expect(unitValues(guard, 'Unit', 'Before')).toEqual(['docker.service']);
    const exec = unitValues(guard, 'Service', 'ExecStart')[0] ?? '';
    expect(exec).toContain(
      'iptables -C OUTPUT -d 169.254.169.254/32 -m owner ! --uid-owner 0 -j REJECT',
    );
    expect(exec).toContain(
      'iptables -I OUTPUT 1 -d 169.254.169.254/32 -m owner ! --uid-owner 0 -j REJECT',
    );
  });
});
