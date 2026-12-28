/**
 * The shadcn-vue copies composed as a labelled form field and server-rendered to plain HTML (no
 * hydration): the shape M2-09's address form will use.
 */
import { describe, expect, it } from 'vitest';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import BaseLayout from '@/layouts/base-layout.astro';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import { renderAstroComponent } from '@/testing/render-astro';
import { LOADED } from '@/testing/representative-data';
import { Button } from './button';
import { Input } from './input';
import { Label } from './label';

const FIELD_ID = 'street-address';

async function renderFormField(): Promise<string> {
  const app = createSSRApp({
    render: () =>
      h('form', { method: 'get', action: '/' }, [
        h(Label, { for: FIELD_ID }, () => 'Street address'),
        h(Input, { id: FIELD_ID, name: 'address', autocomplete: 'street-address' }),
        h(Button, { type: 'submit' }, () => 'Find my legislators'),
      ]),
  });
  return renderToString(app);
}

describe('Button, Input and Label as a form field', () => {
  it('ties the label to the input and gives the button an explicit type', async () => {
    const html = await renderFormField();
    expect(html).toMatch(new RegExp(`<label[^>]*for="${FIELD_ID}"`));
    expect(html).toMatch(new RegExp(`<input[^>]*id="${FIELD_ID}"`));
    expect(html).toMatch(/<button[^>]*type="submit"/);
  });

  it('defaults a button to type="button"', async () => {
    const html = await renderToString(createSSRApp({ render: () => h(Button, null, () => 'Go') }));
    expect(html).toMatch(/<button[^>]*type="button"/);
  });

  it('draws a solid focus ring, never a translucent one', async () => {
    const html = await renderFormField();
    expect(html).toContain('focus-visible:ring-ring');
    expect(html).not.toMatch(/ring-ring\/\d+/);
  });

  it('has no axe findings inside the layout', async () => {
    const page = await renderAstroComponent(
      BaseLayout,
      {
        pageTitle: 'Form field',
        description: 'Form field under test.',
        freshness: LOADED,
        share: null,
      },
      await renderFormField(),
    );
    const findings = await runAxeOnHtml(page);
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });
});
