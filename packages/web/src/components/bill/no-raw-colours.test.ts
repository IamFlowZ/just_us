/**
 * W5: the bill page adds no colour of its own. Its templates use the token utilities (text-muted-
 * foreground, border-border …), whose contrast the token suite proves; an arbitrary value
 * ([#…], [oklch(…)], [rgb(…)]) or an inline style would bypass that proof.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const DIRECTORY = fileURLToPath(new URL('.', import.meta.url));
const SHARED_TEMPLATES = [fileURLToPath(new URL('../scrollable-table.astro', import.meta.url))];
const RAW_COLOUR = /\[(?:#|oklch\(|rgb|hsl|color:)|\bstyle=|#[0-9a-f]{3,8}\b/i;

const templates = [
  ...readdirSync(DIRECTORY)
    .filter((name) => name.endsWith('.astro'))
    .map((name) => join(DIRECTORY, name)),
  ...SHARED_TEMPLATES,
];

describe('bill templates use token colours only (W5)', () => {
  it('finds the templates', () => {
    expect(templates.length).toBeGreaterThanOrEqual(9);
  });

  it.each(templates)('%s has no arbitrary colour or inline style', (path) => {
    const markup = readFileSync(path, 'utf8').split('---').slice(2).join('---');
    expect(markup).not.toMatch(RAW_COLOUR);
  });
});
