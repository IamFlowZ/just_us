/** The House Clerk roll-call XML client: the fallback transport for House votes. */
import { type HttpClient, type HttpResult, ok } from '@just-us/shared';
import {
  type ClerkRollCall,
  clerkRollCallSchema,
  HOUSE_CLERK_ROLL_CALL_ARRAY_PATHS,
} from './roll-call-schema.js';

export { clerkRollCallUrl, HOUSE_CLERK_ORIGIN, isHouseClerkUrl } from './house-clerk-urls.js';

/** Reads Clerk roll-call files. */
export interface HouseClerkClient {
  /**
   * A 404 is `Err({ kind: 'not-found', reason: 'status' })`, the end of a probe. A redirect is also
   * `not-found` (reason 'redirect') and an HTML or empty body is `unexpected-content`; neither ends one.
   */
  readonly getRollCall: (url: URL) => Promise<HttpResult<ClerkRollCall>>;
}

/** Creates the client over the process's `HttpClient` (the Clerk host policy: 2 requests/s). */
export function createHouseClerkClient(http: HttpClient): HouseClerkClient {
  return Object.freeze({
    getRollCall: async (url: URL): Promise<HttpResult<ClerkRollCall>> => {
      const result = await http.getXml(url, clerkRollCallSchema, {
        xml: { arrayPaths: HOUSE_CLERK_ROLL_CALL_ARRAY_PATHS },
      });
      return result.ok
        ? ok({ value: result.value.value['rollcall-vote'], meta: result.value.meta })
        : result;
    },
  });
}
