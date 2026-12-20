import node from '@astrojs/node';
import vue from '@astrojs/vue';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';
import { defaultServerConditions, type Plugin } from 'vite';
import { LOOKUP_REQUEST_BODY_LIMIT_BYTES } from './src/server/lookup/lookup-request-body-limit';

/**
 * Workspace packages export `development` → src/*.ts and have no build step. Vite only adds
 * `development` when NODE_ENV !== 'production', so `astro build` needs it explicitly, for the
 * server-side environments only (`ssr`, and Astro 7's separate `prerender` environment that renders
 * static pages): client bundles must never import a workspace package (audit-dist checks that no
 * workspace code reaches dist/client/_astro).
 */
const WORKSPACE_SOURCE_CONDITION = 'development';
const WORKSPACE_PACKAGES = /^@just-us\//;
/** Vite's name for the browser environment (Astro's ASTRO_VITE_ENVIRONMENT_NAMES.client). */
const CLIENT_ENVIRONMENT_NAME = 'client';

/**
 * `vite.ssr.resolve` reaches only the `ssr` environment; Astro 7 prerenders in a `prerender`
 * environment of its own, so the condition is applied per environment instead.
 */
function workspaceSourcesOnServer(): Plugin {
  return {
    name: 'just-us:workspace-sources-on-server',
    configEnvironment(environmentName) {
      if (environmentName === CLIENT_ENVIRONMENT_NAME) {
        return undefined;
      }
      return {
        resolve: {
          conditions: [WORKSPACE_SOURCE_CONDITION, ...defaultServerConditions],
          // Bundled from source; third-party packages stay external and resolve normally.
          noExternal: [WORKSPACE_PACKAGES],
        },
      };
    },
  };
}

export default defineConfig({
  output: 'static',
  // The lookup form's body is one short field; a larger body is refused (413) when it is read.
  // Middleware mode: nothing starts on import. scripts/serve-web.ts is the server; it refuses
  // methods `new Request` cannot take (TRACE, TRACK, CONNECT) before the adapter, which would
  // otherwise print the request URL to the console (M2-09 review, MAJOR 1).
  adapter: node({ mode: 'middleware', bodySizeLimit: LOOKUP_REQUEST_BODY_LIMIT_BYTES }),
  integrations: [vue()],
  // Replaced by the real origin in M2-10; needed for canonical URLs only.
  site: 'https://example.invalid',
  // 'ignore', not 'never' (M2-09 D2): both trailing-slash redirects (Astro's, and the Node adapter's
  // for static directories) copy the request's query string into Location, before any of our code
  // runs, so an address typed into a URL could come back in a header. src/fetch.ts strips any other
  // redirect. Canonical slash-less URLs are left to the proxy (M2-10), which can redirect without
  // the query.
  trailingSlash: 'ignore',
  // One cached CSS file per build; the weight script counts it once per page.
  build: { format: 'directory', inlineStylesheets: 'never' },
  // Astro 7's default ('jsx') can drop the space between inline elements, which changes how screen
  // readers join adjacent words; `true` collapses whitespace the pre-7 way.
  compressHTML: true,
  security: { checkOrigin: true },
  // No sessions: the site has no accounts and sets no cookies (magic links only, M4).
  session: false,
  vite: {
    plugins: [tailwindcss(), workspaceSourcesOnServer()],
  },
});
