import { type HttpClient, requireHttpSuccess } from '@just-us/shared';
import {
  CONGRESS_LEGISLATORS_CURRENT_URL,
  type CurrentLegislators,
  currentLegislatorsSchema,
} from './congress-legislators-schema.js';

/** The congress-legislators files the crosswalk reads. */
export interface CongressLegislatorsClient {
  /**
   * `legislators-current.json`, validated. Any miss (redirect, 404, HTML) throws HttpMissError:
   * the file must exist. Schema mismatches throw HttpSchemaMismatchError.
   */
  readonly getCurrentLegislators: () => Promise<CurrentLegislators>;
}

/** Binds the client to the process's shared HttpClient (host `unitedstates.github.io`). */
export function createCongressLegislatorsClient(http: HttpClient): CongressLegislatorsClient {
  return Object.freeze({
    getCurrentLegislators: async (): Promise<CurrentLegislators> =>
      requireHttpSuccess(
        await http.getJson(new URL(CONGRESS_LEGISLATORS_CURRENT_URL), currentLegislatorsSchema),
      ).value,
  });
}
