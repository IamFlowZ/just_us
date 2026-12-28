/**
 * /robots.txt (M2-15): allows everything but the lookup's result route and names the sitemap index
 * on this build's origin. Astro writes it to dist/client/robots.txt.
 */
import type { APIRoute } from 'astro';
import { siteOriginOf } from '@/server/astro-site-origin';
import { renderRobotsTxt } from '@/server/sitemap/robots-txt';
import { textResponse } from '@/server/sitemap/sitemap-endpoints';

export const GET: APIRoute = (context) => textResponse(renderRobotsTxt(siteOriginOf(context)));
