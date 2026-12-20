/**
 * /sitemap-<group>.xml (M2-15): one urlset per non-empty sitemap group (pages, legislators, bills,
 * votes), prerendered from the build's one snapshot with the routes' own path functions. An empty
 * group emits no file and is left out of the index.
 */
import type { APIRoute, GetStaticPaths } from 'astro';
import { getSitePages } from '@/server/site-pages';
import {
  nonEmptySitemapGroups,
  readSitemapInputs,
  xmlResponse,
} from '@/server/sitemap/sitemap-endpoints';
import { parseSitemapGroup } from '@/server/sitemap/sitemap-groups';
import { sitemapPathsByGroup } from '@/server/sitemap/sitemap-paths';
import { renderUrlset } from '@/server/sitemap/sitemap-xml';
import { withErrorCodeInMessage } from '@/server/static-paths-errors';

export const getStaticPaths = (() =>
  withErrorCodeInMessage(async () =>
    nonEmptySitemapGroups(sitemapPathsByGroup(await getSitePages())).map((group) => ({
      params: { group },
    })),
  )) satisfies GetStaticPaths;

export const GET: APIRoute = (context) =>
  withErrorCodeInMessage(async () => {
    const group = parseSitemapGroup(context.params['group']);
    if (group === undefined) {
      throw new Error(
        `impossible: unknown sitemap group ${JSON.stringify(context.params['group'])}`,
      );
    }
    const inputs = await readSitemapInputs(context);
    return xmlResponse(
      renderUrlset(inputs.origin, inputs.pathsByGroup[group], inputs.lastModified),
    );
  });
