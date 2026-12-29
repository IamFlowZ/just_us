import node from '@astrojs/node';
import vue from '@astrojs/vue';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';
import { defaultServerConditions, type Plugin } from 'vite';
import {
  DIGEST_SIGNUP_INVALID_CODE,
  DIGEST_SIGNUP_VARIABLE,
  resolveDigestSignup,
} from './src/server/digest-signup-switch.js';
import { LOOKUP_REQUEST_BODY_LIMIT_BYTES } from './src/server/lookup/lookup-request-body-limit';
import {
  describeSiteOriginProblem,
  resolveSiteConfiguration,
  SITE_ORIGIN_INVALID_CODE,
  SITE_ORIGIN_VARIABLE,
  type SiteConfiguration,
} from './src/server/site-origin.js';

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

/**
 * SITE_ORIGIN (M2-10) sets the canonical origin and the one host whose X-Forwarded-* headers Astro
 * trusts behind Caddy. Unset on laptop builds and in web-check: example.invalid and no trust.
 */
function siteSettingsFromEnvironment(): SiteConfiguration {
  const resolution = resolveSiteConfiguration(process.env[SITE_ORIGIN_VARIABLE]);
  if (resolution.kind === 'invalid') {
    // The config loader cannot import @just-us/shared (see site-origin.ts), so the build fails with
    // the typed error's code in the message instead of the class itself.
    throw new Error(
      `${SITE_ORIGIN_INVALID_CODE}: ${describeSiteOriginProblem(resolution.value, resolution.problem)}`,
    );
  }
  return resolution.configuration;
}

/** DIGEST_SIGNUP_OPEN (M4-01): unset means closed. */
function digestSignupFromEnvironment(): boolean {
  const resolution = resolveDigestSignup(process.env[DIGEST_SIGNUP_VARIABLE]);
  if (resolution.kind === 'invalid') {
    throw new Error(`${DIGEST_SIGNUP_INVALID_CODE}: ${resolution.problem}`);
  }
  return resolution.isOpen;
}

const siteSettings = siteSettingsFromEnvironment();

export default defineConfig({
  output: 'static',
  // The lookup form's body is one short field; a larger body is refused (413) when it is read.
  // Middleware mode: nothing starts on import. scripts/serve-web.ts is the server; it refuses
  // methods `new Request` cannot take (TRACE, TRACK, CONNECT) before the adapter, which would
  // otherwise print the request URL to the console (M2-09 review, MAJOR 1).
  adapter: node({ mode: 'middleware', bodySizeLimit: LOOKUP_REQUEST_BODY_LIMIT_BYTES }),
  integrations: [vue()],
  // SITE_ORIGIN (M2-10): canonical URLs and the one host whose forwarded headers are trusted.
  site: siteSettings.site,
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
  security: {
    checkOrigin: true,
    allowedDomains: [...siteSettings.allowedDomains],
    // Hashed script-src/style-src in a <meta> CSP on every page (M2-10 Q2); Caddy's header CSP
    // carries frame-ancestors, base-uri, object-src and form-action, which a meta CSP cannot.
    csp: true,
  },
  // No sessions: the site has no accounts and sets no cookies (magic links only, M4).
  session: false,
  vite: {
    define: { __DIGEST_SIGNUP_OPEN__: JSON.stringify(digestSignupFromEnvironment()) },
    plugins: [tailwindcss(), workspaceSourcesOnServer()],
  },
});
