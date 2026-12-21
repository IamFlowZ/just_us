/**
 * M2-18 U4, tester round: process-level survival. A checked-out client whose backend dies must not
 * crash the process (the new listener). An idle pooled client that dies still crashes a process with no
 * `pool.on('error')` (documented fail-fast), so the listener did not swallow that case.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const CHILD = fileURLToPath(new URL('./client-process-survival.child.ts', import.meta.url));
const PACKAGE_DIR = fileURLToPath(new URL('../../', import.meta.url));

function run(mode: string): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(
    process.execPath,
    ['--conditions=development', '--import', 'tsx', CHILD, mode],
    { cwd: PACKAGE_DIR, encoding: 'utf8', timeout: 60_000, env: process.env },
  );
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('process survival when a backend dies', () => {
  it('checked-out client: process survives and exits 0', () => {
    const result = run('checked-out');
    expect(result.stderr).not.toMatch(/Unhandled 'error' event/);
    expect(result.stdout).toContain('SURVIVED');
    expect(result.status).toBe(0);
  });

  it('idle pooled client with no pool error handler: still fails fast (documented, not swallowed)', () => {
    const result = run('idle');
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain('SURVIVED');
  });
});
