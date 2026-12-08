import { describe, expect, it } from 'vitest';
import { RULES_DISABLED_IN_JSDOM, runAxeOnHtml } from './axe-in-jsdom.js';

const document = (body: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Probe</title></head><body><main><h1>Probe</h1>${body}</main></body></html>`;

describe('runAxeOnHtml is not vacuous', () => {
  it('finds nothing on a clean document', async () => {
    expect(await runAxeOnHtml(document('<p>Fine.</p>'))).toEqual([]);
  });

  it('reports an image without alt text', async () => {
    const findings = await runAxeOnHtml(document('<img src="/x.png">'));
    expect(findings.map((finding) => finding.ruleId)).toContain('image-alt');
  });

  it('reports an unlabelled input', async () => {
    const findings = await runAxeOnHtml(document('<input type="text">'));
    expect(findings.map((finding) => finding.ruleId)).toContain('label');
  });

  it('reports a page with no lang and content outside landmarks', async () => {
    const findings = await runAxeOnHtml(
      '<!doctype html><html><head><title>x</title></head><body><p>loose</p></body></html>',
    );
    expect(findings.map((finding) => finding.ruleId)).toEqual(
      expect.arrayContaining(['html-has-lang', 'region']),
    );
  });

  it('turns off colour contrast and nothing else', () => {
    expect(Object.keys(RULES_DISABLED_IN_JSDOM)).toEqual(['color-contrast']);
  });
});
