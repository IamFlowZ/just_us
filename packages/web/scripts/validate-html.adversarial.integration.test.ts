/**
 * M2-16 tester: validate-html.ts run as the justfile runs it, over small dists, with a preload
 * (NODE_OPTIONS=--require) that makes the html-validate child crash or be killed on a chosen page.
 * No database needed.
 */
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const WEB_PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const VALIDATE_HTML = join(WEB_PACKAGE_ROOT, 'scripts', 'validate-html.ts');

const validPage = (title = 'A fine title'): string =>
  `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>${title}</title>\n</head>\n<body>\n<main id="main-content">\n<h1>Heading</h1>\n<p>Text.</p>\n</main>\n</body>\n</html>\n`;

interface RunResult {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly output: string;
  readonly timedOut: boolean;
}

function runValidateHtml(
  target: string,
  extraEnvironment: Readonly<Record<string, string>> = {},
  timeoutMilliseconds = 120_000,
): Promise<RunResult> {
  const { NODE_OPTIONS: _ignored, ...environment } = process.env;
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ['--conditions=development', '--import', 'tsx', VALIDATE_HTML, target],
      { cwd: WEB_PACKAGE_ROOT, env: { ...environment, ...extraEnvironment } },
    );
    let output = '';
    let timedOut = false;
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMilliseconds);
    child.on('close', (exitCode, signal) => {
      clearTimeout(timer);
      resolve({ exitCode, signal, output, timedOut });
    });
  });
}

let directory = '';
let preload = '';
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'validate-html-adversarial-'));
  preload = join(
    directory,
    '..',
    `preload-${Date.now()}-${Math.random().toString(16).slice(2)}.cjs`,
  );
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
  await rm(preload, { force: true });
});

async function writePages(count: number, prefix = 'p'): Promise<void> {
  await Promise.all(
    Array.from({ length: count }, (_, index) =>
      writeFile(join(directory, `${prefix}${String(index).padStart(5, '0')}.html`), validPage()),
    ),
  );
}

describe('validate-html over a small dist', () => {
  it('passes a valid page with exit code 0', async () => {
    await writePages(3);
    const result = await runValidateHtml(directory);
    expect(result.output).toContain('3 page(s) pass');
    expect(result.exitCode).toBe(0);
  });

  it('keeps long-title enforced: a 71-character title fails, 70 passes', async () => {
    await writeFile(join(directory, 'ok.html'), validPage('x'.repeat(70)));
    expect((await runValidateHtml(directory)).exitCode).toBe(0);
    await writeFile(join(directory, 'long.html'), validPage('x'.repeat(71)));
    const result = await runValidateHtml(directory);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('long.html');
    expect(result.output).toMatch(/long-title/);
  });

  it('reports a rule violation in a nested page by its relative path', async () => {
    await mkdir(join(directory, 'bills', 'x'), { recursive: true });
    await writeFile(
      join(directory, 'bills', 'x', 'index.html'),
      validPage().replace('<h1>Heading</h1>', '<h1>a</h1><h1>b</h1>'),
    );
    const result = await runValidateHtml(directory);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('bills/x/index.html');
  });

  it('reports a bad page that sits in a later batch (401 pages)', async () => {
    await writePages(400);
    await writeFile(join(directory, 'zzz-bad.html'), validPage('x'.repeat(80)));
    const result = await runValidateHtml(directory);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('zzz-bad.html');
    expect(result.output).toMatch(/1 of 2 batch/);
  }, 180_000);

  it('exits non-zero with a message when no directory argument is given', async () => {
    const { NODE_OPTIONS: _ignored, ...environment } = process.env;
    const exit = await new Promise<number | null>((resolve) => {
      const child = spawn(
        process.execPath,
        ['--conditions=development', '--import', 'tsx', VALIDATE_HTML],
        { cwd: WEB_PACKAGE_ROOT, env: environment },
      );
      child.on('close', resolve);
    });
    expect(exit).toBe(1);
  });

  it('exits non-zero when the directory does not exist', async () => {
    const result = await runValidateHtml(join(directory, 'missing'));
    expect(result.exitCode).not.toBe(0);
  });

  it('does not report success for a dist with no pages at all', async () => {
    const result = await runValidateHtml(directory);
    // The previous command (html-validate "dist/client/**/*.html") failed on a glob that matched nothing.
    expect(result.exitCode).not.toBe(0);
  });
});

describe('a batch whose CLI dies partway fails the whole check and names the batch', () => {
  async function plantCrash(kind: 'exit' | 'kill'): Promise<RunResult> {
    await writePages(400); // batch 1 (p00000..p00399)
    await writeFile(join(directory, 'zzz-crash.html'), validPage()); // lands alone in batch 2
    const behaviour = kind === 'exit' ? 'process.exit(7)' : "process.kill(process.pid, 'SIGKILL')";
    await writeFile(
      preload,
      `if (process.argv.some((argument) => argument.endsWith('zzz-crash.html'))) { ${behaviour}; }\n`,
    );
    return runValidateHtml(directory, { NODE_OPTIONS: `--require ${preload}` });
  }

  it('CLI exits 7 in batch 2: overall exit non-zero, batch named', async () => {
    const result = await plantCrash('exit');
    expect(result.exitCode).toBe(1);
    expect(result.output).toMatch(/1 of 2 batch/);
    expect(result.output).toMatch(/batch\s*2\b|zzz-crash\.html/);
  }, 180_000);

  it('CLI killed by SIGKILL in batch 2: overall exit non-zero, batch named', async () => {
    const result = await plantCrash('kill');
    expect(result.exitCode).toBe(1);
    expect(result.output).toMatch(/killed by SIGKILL/);
    expect(result.output).toMatch(/batch\s*2\b|zzz-crash\.html/);
  }, 180_000);

  it('CLI that hangs forever in batch 2: the check gives up with a failure instead of hanging', async () => {
    await writePages(400);
    await writeFile(join(directory, 'zzz-hang.html'), validPage());
    await writeFile(
      preload,
      "if (process.argv.some((argument) => argument.endsWith('zzz-hang.html'))) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); }\n",
    );
    const result = await runValidateHtml(
      directory,
      { NODE_OPTIONS: `--require ${preload}` },
      45_000,
    );
    // Without a per-batch timeout the runner never finishes: the harness has to kill it.
    expect(result.timedOut).toBe(false);
    expect(result.exitCode).toBe(1);
  }, 120_000);
});
