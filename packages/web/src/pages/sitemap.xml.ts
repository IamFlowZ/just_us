/**
 * /sitemap.xml (M2-15): the sitemap index over the non-empty sitemap groups, prerendered from the
 * build's one snapshot. Astro writes it to dist/client/sitemap.xml.
 */
import type { APIRoute } from 'astro';
import { readSitemapInputs, xmlResponse } from '@/server/sitemap/sitemap-endpoints';
import { renderSitemapIndex } from '@/server/sitemap/sitemap-xml';
import { withErrorCodeInMessage } from '@/server/static-paths-errors';

export const GET: APIRoute = (context) =>
  withErrorCodeInMessage(async () => {
    const inputs = await readSitemapInputs(context);
    return xmlResponse(
      renderSitemapIndex(inputs.origin, inputs.nonEmptyGroups, inputs.lastModified),
    );
  });
