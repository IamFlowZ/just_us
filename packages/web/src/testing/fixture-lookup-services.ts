/**
 * Test-only replacement for `@/server/lookup/lookup-services`, swapped in by the Vite alias in
 * astro.lookup-fixture.config.ts. Same export, same production wiring (real limiter, gate, database
 * through WEB_DATABASE_URL), except that the Census is replayed from the recorded fixtures by
 * scenario and the logger writes JSON to stdout at trace. Nothing here ever reaches the real Census.
 */
import {
  GEOCODER_FIXTURE_DIRECTORY,
  hangUntilAborted,
  loadCascadeRecordings,
  respondText,
  routedFetch,
  statehouseGapRoutes,
} from '@just-us/geo/testing';
import {
  createHttpClient,
  createLogger,
  type FetchFunction,
  instantClock,
  loadEnvironment,
  replayFetch,
} from '@just-us/shared';
import { z } from 'zod';
import {
  createLookupServices,
  LOOKUP_LOG_COMPONENT,
  type LookupServices,
} from '../server/lookup/lookup-services.js';

/** How the fixture server answers Census requests. */
export const LOOKUP_FIXTURE_SCENARIOS = [
  'normal',
  'current-gap',
  'census-down',
  'census-slow',
] as const;

/** One of {@link LOOKUP_FIXTURE_SCENARIOS}. */
export type LookupFixtureScenario = (typeof LOOKUP_FIXTURE_SCENARIOS)[number];

export const LOOKUP_FIXTURE_SCENARIO_VARIABLE = 'LOOKUP_FIXTURE_SCENARIO';

/** Short, so the census-slow scenario finishes quickly; the production deadline is 15 s. */
export const FIXTURE_DEADLINE_MS = 2_000;

const SERVICE_UNAVAILABLE_STATUS = 503;

const fixtureEnvironmentSchema = z.object({
  [LOOKUP_FIXTURE_SCENARIO_VARIABLE]: z.enum(LOOKUP_FIXTURE_SCENARIOS),
});

/** The recorded-Census fetch for a scenario. */
export function fixtureCensusFetch(scenario: LookupFixtureScenario): FetchFunction {
  switch (scenario) {
    case 'normal':
      return replayFetch({ directory: GEOCODER_FIXTURE_DIRECTORY });
    case 'current-gap': {
      const routed = loadCascadeRecordings().then((recordings) =>
        routedFetch(statehouseGapRoutes(recordings)),
      );
      return async (url, init) => (await routed).fetch(url, init);
    }
    case 'census-down':
      return respondText('Service Unavailable', SERVICE_UNAVAILABLE_STATUS, 'text/plain');
    case 'census-slow':
      return hangUntilAborted();
  }
}

let services: LookupServices | undefined;

/** The fixture server's services, memoised like production's. */
export function getLookupServices(): LookupServices {
  if (services === undefined) {
    const scenario = loadEnvironment(fixtureEnvironmentSchema, process.env)[
      LOOKUP_FIXTURE_SCENARIO_VARIABLE
    ];
    const logger = createLogger({
      level: 'trace',
      stream: 'stdout',
      pretty: false,
      bindings: { component: LOOKUP_LOG_COMPONENT },
    });
    // instantClock: the client's retry backoff and host waits finish at once (census-down stays fast).
    const http = createHttpClient({
      fetch: fixtureCensusFetch(scenario),
      clock: instantClock(),
      logger,
    });
    services = createLookupServices(process.env, { http, logger, deadlineMs: FIXTURE_DEADLINE_MS });
  }
  return services;
}
