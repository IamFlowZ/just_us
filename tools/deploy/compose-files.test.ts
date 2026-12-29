import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseYamlFile, readRepositoryFile, variableReference } from './deploy-files.js';

const serviceSchema = z
  .object({
    image: z.string().optional(),
    container_name: z.string().optional(),
    env_file: z.union([z.string(), z.array(z.string())]).optional(),
    environment: z.record(z.string(), z.string()).optional(),
    ports: z.array(z.string()).optional(),
    volumes: z.array(z.string()).optional(),
    network_mode: z.string().optional(),
    profiles: z.array(z.string()).optional(),
    read_only: z.boolean().optional(),
    logging: z
      .object({ driver: z.string(), options: z.record(z.string(), z.string()).optional() })
      .optional(),
  })
  .loose();
const composeSchema = z.object({ services: z.record(z.string(), serviceSchema) }).loose();

const common = composeSchema.parse(parseYamlFile('deploy/compose.yml'));
const staging = composeSchema.parse(parseYamlFile('deploy/compose.staging.yml'));
const local = composeSchema.parse(parseYamlFile('deploy/compose.local.yml'));
const allFiles = { common, staging, local };

describe('deploy compose files (M2-10 §7.2)', () => {
  it.each(Object.entries(allFiles))('%s: every published port binds 127.0.0.1', (_name, file) => {
    for (const service of Object.values(file.services)) {
      for (const port of service.ports ?? []) {
        expect(port).toMatch(/^127\.0\.0\.1:/);
      }
    }
  });

  it('staging: web and jobs share the host network; web listens on 127.0.0.1; postgres on loopback only', () => {
    expect(staging.services['web']?.network_mode).toBe('host');
    expect(staging.services['jobs']?.network_mode).toBe('host');
    expect(staging.services['web']?.environment?.['HOST']).toBe('127.0.0.1');
    expect(staging.services['postgres']?.ports).toEqual(['127.0.0.1:5432:5432']);
  });

  it('jobs: profile jobs, no log driver (the unit captures its output)', () => {
    expect(common.services['jobs']?.profiles).toEqual(['jobs']);
    // The site build runs here, so the digest sign-up switch comes from host.env, blank when unset (M4-01).
    expect(common.services['jobs']?.environment).toMatchObject({
      DIGEST_SIGNUP_OPEN: variableReference('DIGEST_SIGNUP_OPEN:-'),
    });
    expect(common.services['web']?.environment).not.toHaveProperty('DIGEST_SIGNUP_OPEN');
    expect(readRepositoryFile('deploy/env/host.env.example')).toMatch(/^DIGEST_SIGNUP_OPEN=$/m);
    expect(common.services['jobs']?.logging?.driver).toBe('none');
  });

  it('every env_file sits under ' + variableReference('JUST_US_CONFIG_DIR...'), () => {
    for (const service of Object.values(common.services)) {
      const files = service.env_file === undefined ? [] : [service.env_file].flat();
      for (const file of files) {
        expect(file).toMatch(/^\$\{JUST_US_CONFIG_DIR:-\/etc\/just-us\}\/[a-z]+\.env$/);
      }
    }
  });

  it('web mounts the site read-only with a read-only root filesystem; jobs mounts it read-write', () => {
    expect(common.services['web']?.volumes).toEqual([
      variableReference('JUST_US_SITE_DIR:-/srv/just-us/site') + ':/app/site:ro',
    ]);
    expect(common.services['web']?.read_only).toBe(true);
    expect(common.services['jobs']?.volumes).toEqual([
      variableReference('JUST_US_SITE_DIR:-/srv/just-us/site') + ':/app/site',
    ]);
  });

  it('staging jobs: the rolled access logs, and the site hosts the fold treats as no referrer (M2-25)', () => {
    expect(staging.services['jobs']?.volumes).toEqual([
      `${variableReference('JUST_US_PAGE_VIEW_LOGS_DIR:-/srv/just-us/state/page-view-logs')}:/app/page-view-logs`,
    ]);
    expect(staging.services['jobs']?.environment).toEqual({
      SITE_ADDRESS: variableReference('SITE_ADDRESS:-'),
      WWW_SITE_ADDRESS: variableReference('WWW_SITE_ADDRESS:-'),
    });
    expect(readRepositoryFile('deploy/bin/just-us-fold-page-views')).toContain(
      'CONTAINER_DIR=/app/page-view-logs\n',
    );
    // The laptop stack never folds.
    expect(readRepositoryFile('deploy/compose.local.yml')).not.toContain('page-view-logs');
  });

  it('postgres keeps the container name the dump-production recipe execs into', () => {
    expect(common.services['postgres']?.container_name).toBe(
      variableReference('POSTGRES_CONTAINER_NAME:-just_us_postgres'),
    );
    expect(readRepositoryFile('justfile')).toContain(
      'docker exec just_us_postgres pg_dump --username=justus',
    );
    expect(common.services['postgres']?.image).toBe('postgres:17.12-alpine');
  });

  it('contains no literal password', () => {
    for (const path of [
      'deploy/compose.yml',
      'deploy/compose.staging.yml',
      'deploy/compose.local.yml',
    ]) {
      expect(readRepositoryFile(path)).not.toMatch(/PASSWORD\s*:/);
      expect(readRepositoryFile(path)).not.toMatch(/postgres:\/\/[^$\s]+:[^$\s]+@/);
    }
  });

  it('local: never the dev container name or volume', () => {
    expect(readRepositoryFile('deploy/laptop/local-stack.sh')).toContain(
      'POSTGRES_CONTAINER_NAME=just_us_local_postgres',
    );
    expect(readRepositoryFile('deploy/laptop/local-stack.sh')).toContain(
      'PGDATA_VOLUME=just-us-local-pgdata',
    );
    expect(local.services['postgres']?.ports).toEqual(['127.0.0.1:5434:5432']);
  });
});
