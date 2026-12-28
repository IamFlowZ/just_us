import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listRepositoryDirectory, REPOSITORY_ROOT, readRepositoryFile } from './deploy-files.js';

const RUNBOOK_PATH = 'docs/research/ec2-staging-runbook.md';
const runbook = readRepositoryFile(RUNBOOK_PATH);
const justfile = readRepositoryFile('justfile');

describe('the staging runbook (M2-10 AC3)', () => {
  it('names only just-us-* commands that exist in deploy/bin', () => {
    const named = new Set([...runbook.matchAll(/\bjust-us-[a-z-]+\b/g)].map((match) => match[0]));
    const scripts = new Set(listRepositoryDirectory('deploy/bin'));
    const notCommands = new Set([
      'just-us-staging',
      'just-us-alert',
      'just-us-web',
      'just-us-jobs',
      // unit, image, stack and log names, not commands
      'just-us-imds-guard',
      'just-us-ingest-federal',
      'just-us-ingest-indiana',
      'just-us-dump',
      'just-us-first-boot',
      'just-us-publish',
    ]);
    for (const command of named) {
      if (!notCommands.has(command)) {
        expect(scripts.has(command), `${command} is named in the runbook`).toBe(true);
      }
    }
    expect(named.has('just-us-status')).toBe(true);
  });

  it('names only just deploy-* recipes that exist', () => {
    const recipes = [...runbook.matchAll(/\bjust (deploy-[a-z-]+)/g)].map((match) => match[1]);
    expect(recipes.length).toBeGreaterThan(0);
    for (const recipe of recipes) {
      expect(justfile, recipe).toMatch(new RegExp(`^${recipe}\\b`, 'm'));
    }
  });

  it('names only deploy/ paths that exist', () => {
    const paths = [...runbook.matchAll(/`(deploy\/[A-Za-z0-9._/-]+)`/g)].map(
      (match) => match[1] ?? '',
    );
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) {
      expect(existsSync(join(REPOSITORY_ROOT, path)), path).toBe(true);
    }
  });

  it('lists all ten blocking inputs with their variables from deploy/inputs.env', () => {
    const inputs = readRepositoryFile('deploy/inputs.env');
    for (let input = 1; input <= 10; input += 1) {
      expect(runbook).toMatch(new RegExp(`^\\| ${input} \\|`, 'm'));
      expect(inputs).toContain(`# Input ${input}:`);
    }
    for (const variable of [
      'AWS_REGION',
      'SITE_ADDRESS',
      'ACME_EMAIL',
      'CADDY_TLS',
      'KEY_PAIR_NAME',
      'SSH_CIDR',
      'FEDERAL_RATE',
      'JUST_US_DATABASE',
      'STACK_NAME',
      'DEPLOY_BUCKET',
      'BUDGET_EMAIL',
    ]) {
      expect(runbook).toContain(variable);
      expect(inputs).toMatch(new RegExp(`^${variable}=`, 'm'));
    }
  });

  it('carries the acceptance checklist S1–S15, including the shared-bucket and spoofed X-Forwarded-For test', () => {
    for (let check = 1; check <= 15; check += 1) {
      expect(runbook).toMatch(new RegExp(`^\\| S${check} \\|`, 'm'));
    }
    expect(runbook).toContain('--spoof');
    expect(runbook).toContain('X-Forwarded-For');
    expect(runbook).toMatch(/Shared-bucket/);
  });
});
