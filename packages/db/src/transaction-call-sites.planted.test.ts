/**
 * M2-18 U4, tester round: the convention test must actually block a planted direct call. Copies the
 * real convention test into a throwaway tree (packages/db/.planted-tree, outside every src/ scan and
 * named *.check.ts so no parent run picks it up), plants a direct call there and runs it in a child
 * vitest. The real tree is never touched, so parallel files cannot see the plant.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const PACKAGE_DIR = fileURLToPath(new URL('../', import.meta.url));
const REAL_CONVENTION = fileURLToPath(new URL('./transaction-call-sites.test.ts', import.meta.url));
const SCRATCH = mkdtempSync(join(PACKAGE_DIR, '.planted-tree-'));
const WORD = ['trans', 'action'].join('');

afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

function buildTree(name: string, plantedSource: string | undefined): string {
  const root = join(SCRATCH, name);
  for (const pkg of ['db', 'ingest', 'web']) {
    mkdirSync(join(root, 'packages', pkg, 'src'), { recursive: true });
  }
  writeFileSync(
    join(root, 'packages/db/src/with-transaction.ts'),
    `export const w = (d: any) => d.${WORD}(async () => 1);\n`,
  );
  writeFileSync(join(root, 'packages/ingest/src/a.ts'), 'export const a = 1;\n');
  writeFileSync(join(root, 'packages/web/src/b.ts'), 'export const b = 1;\n');
  if (plantedSource !== undefined) {
    writeFileSync(join(root, 'packages/ingest/src/planted.ts'), plantedSource);
  }
  copyFileSync(REAL_CONVENTION, join(root, 'packages/db/src/convention.check.ts'));
  writeFileSync(
    join(root, 'vitest.config.mjs'),
    `export default { test: { include: ['packages/db/src/convention.check.ts'], root: ${JSON.stringify(root)} } };\n`,
  );
  return root;
}

function runConvention(root: string): { status: number | null; output: string } {
  const result = spawnSync('npx', ['vitest', 'run', '--config', join(root, 'vitest.config.mjs')], {
    cwd: PACKAGE_DIR,
    encoding: 'utf8',
    timeout: 120_000,
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe('the real convention test blocks planted direct transaction calls', () => {
  it('control: a tree with no plant passes', () => {
    expect(runConvention(buildTree('clean', undefined)).status).toBe(0);
  }, 150_000);

  it.each([
    ['plain call', `export const x = (db: any) => db.${WORD}(async () => 1);\n`],
    [
      'whitespace before the paren',
      `export const x = (db: any) => db.${WORD}   (async () => 1);\n`,
    ],
    ['line break before the paren', `export const x = (db: any) => db.${WORD}\n(async () => 1);\n`],
  ])(
    '%s fails and names the file',
    (name, source) => {
      const { status, output } = runConvention(buildTree(name.replaceAll(' ', '-'), source));
      expect(status).not.toBe(0);
      expect(output).toContain('planted.ts');
    },
    150_000,
  );

  it('a mention in a comment is not flagged', () => {
    const root = buildTree('comment', `// db.${WORD}(x) is forbidden\nexport const y = 1;\n`);
    expect(runConvention(root).status).toBe(0);
  }, 150_000);
});
