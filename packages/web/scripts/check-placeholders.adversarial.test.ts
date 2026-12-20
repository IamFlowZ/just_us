import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { builtSiteFromText } from './built-site.js';
import {
  findPlaceholders,
  formatPlaceholderFindings,
  MAX_PLACEHOLDER_REPORT_LINES,
} from './check-placeholders.js';

const page = (body: string): string =>
  `<!DOCTYPE html><html lang="en"><head><title>T</title></head><body>${body}</body></html>`;

describe('placeholder guard, adversarial', () => {
  it('catches a mark in another page type (bill page)', () => {
    const site = builtSiteFromText({
      'bills/in/2026/hb/1001/index.html': page('<p>PLACEHOLDER: oops</p>'),
    });
    expect(findPlaceholders(site).map((f) => f.relativePath)).toEqual([
      'bills/in/2026/hb/1001/index.html',
    ]);
  });
  it('catches a mark inside an attribute and inside an HTML comment, head, and title', () => {
    for (const html of [
      '<a href="/x" title="PLACEHOLDER: attr">x</a>',
      '<!-- PLACEHOLDER: comment -->',
      '<meta name="description" content="PLACEHOLDER: meta">',
    ]) {
      expect(findPlaceholders(builtSiteFromText({ 'index.html': page(html) }))).toHaveLength(1);
    }
  });
  it('bounds the report to the line cap across thousands of pages', () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 3000; i += 1)
      files[`bills/${i}/index.html`] = page('<p>PLACEHOLDER: x</p>');
    const findings = findPlaceholders(builtSiteFromText(files));
    expect(findings).toHaveLength(3000);
    const report = formatPlaceholderFindings(findings);
    expect(report.split('\n').length).toBeLessThanOrEqual(MAX_PLACEHOLDER_REPORT_LINES + 2);
  });
  it('is not fooled by a lower-case word "placeholders" in prose', () => {
    expect(
      findPlaceholders(
        builtSiteFromText({ 'index.html': page('<p>vehicle bills are placeholders: yes</p>') }),
      ),
    ).toEqual([]);
  });
  it.fails('KNOWN GAP: an entity-encoded colon slips past the guard', () => {
    expect(
      findPlaceholders(builtSiteFromText({ 'index.html': page('<p>PLACEHOLDER&#58; x</p>') })),
    ).toHaveLength(1);
  });
  it.fails('KNOWN GAP: a marker split by a tag slips past the guard', () => {
    expect(
      findPlaceholders(builtSiteFromText({ 'index.html': page('<p>PLACE<wbr>HOLDER: x</p>') })),
    ).toHaveLength(1);
  });
  it('the command exits 1 on a planted mark with bounded stderr, and 0 when clean', () => {
    const scriptPath = fileURLToPath(new URL('./check-placeholders.ts', import.meta.url));
    const run = (html: string): { status: number | null; stderr: string } => {
      const dir = mkdtempSync(join(tmpdir(), 'ph-'));
      mkdirSync(join(dir, 'a'), { recursive: true });
      writeFileSync(join(dir, 'index.html'), page(html));
      writeFileSync(join(dir, 'a', 'index.html'), page('<p>ok</p>'));
      const result = spawnSync(
        process.execPath,
        ['--conditions=development', '--import', 'tsx', scriptPath, dir],
        { encoding: 'utf8' },
      );
      return { status: result.status, stderr: result.stderr };
    };
    const bad = run('<p>PLACEHOLDER: x</p>');
    expect(bad.status).toBe(1);
    expect(bad.stderr.length).toBeLessThan(2000);
    expect(run('<p>fine</p>').status).toBe(0);
  }, 60_000);
});
