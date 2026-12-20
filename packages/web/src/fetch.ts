/**
 * The app's fetch handler (Astro 7 `src/fetch.ts`): Astro's own pipeline, wrapped so that no
 * response echoes the request URL (M2-09 defect D2, see server/no-echo-fetch.ts). It runs before
 * Astro's trailing-slash handling and routing; static files are served before it by the adapter.
 */
import { astro, FetchState } from 'astro/fetch';
import { guardLookupResultsVariants, withoutEchoedUrl } from './server/no-echo-fetch';

export default {
  async fetch(request: Request): Promise<Response> {
    return (
      guardLookupResultsVariants(request) ?? withoutEchoedUrl(await astro(new FetchState(request)))
    );
  },
};
