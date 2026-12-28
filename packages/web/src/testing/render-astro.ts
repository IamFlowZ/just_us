/**
 * Renders .astro components to HTML strings through Astro's Container API, with the Vue server
 * renderer loaded so components that use shadcn-vue copies render to plain HTML. Only usable in the
 * `web` Vitest project, which compiles .astro imports.
 */
import vueServerRenderer from '@astrojs/vue/server.js';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { UNSET_SITE_ORIGIN } from '../server/site-origin.js';

/** What the Container API renders: any compiled .astro component. */
export type AstroComponent = Parameters<AstroContainer['renderToString']>[0];

/** The Vue integration's package name; the container matches renderers by it. */
const VUE_RENDERER_NAME = '@astrojs/vue';

let containerPromise: Promise<AstroContainer> | undefined;

async function createContainer(): Promise<AstroContainer> {
  const container = await AstroContainer.create({
    // The base layout reads the origin for its canonical and preview URLs (M2-29), as a build without
    // SITE_ORIGIN would.
    astroConfig: { site: UNSET_SITE_ORIGIN },
  });
  container.addServerRenderer({ name: VUE_RENDERER_NAME, renderer: vueServerRenderer });
  return container;
}

/** Renders `component` with `props` (and optional default-slot HTML) to an HTML string. */
export async function renderAstroComponent<Props extends Readonly<Record<string, unknown>>>(
  component: AstroComponent,
  props: Props,
  defaultSlotHtml?: string,
): Promise<string> {
  containerPromise ??= createContainer();
  const container = await containerPromise;
  return container.renderToString(component, {
    props: { ...props },
    ...(defaultSlotHtml === undefined ? {} : { slots: { default: defaultSlotHtml } }),
  });
}
