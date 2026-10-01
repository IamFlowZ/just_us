/**
 * Independent acceptance test for card M1-05's "Redirect-to-HTML responses are treated as
 * not-found, never parsed" criterion. Exercises `createSenateGovClient` against the recorded 30x
 * fixtures (a missing detail, a missing menu) and a synthetic 200 text/html response standing in
 * for a senate.gov outage page served at a detail URL, proving the XML schema is never reached.
 * Derived from docs/design/M1-05-senate-votes.md §3.8/§5, independent of senate-gov-client.test.ts.
 */
import { createHttpClient, type FetchFunction, HttpMissError, instantClock } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { createSenateGovClient, type SenateGovClient } from './senate-gov-client.js';
import { rollCallVoteUrl, voteMenuUrl } from './senate-gov-urls.js';
import { readFixtureBody } from './testing/fixture-documents.js';
import { replayFixtures, routeFetch } from './testing/test-http.js';

function client(fetch: FetchFunction): SenateGovClient {
  return createSenateGovClient(createHttpClient({ fetch, clock: instantClock(), random: () => 0 }));
}

describe('SenateGovClient: 30x responses are not-found, never parsed', () => {
  it('a missing roll-call detail (301 to roll-call-vote-not-available.htm) is not-found with a location', async () => {
    const outcome = await client(replayFixtures()).getRollCallVote(119, 2, 999);
    expect(outcome).toMatchObject({
      kind: 'not-found',
      location: 'https://www.senate.gov/legislative/roll-call-vote-not-available.htm',
    });
  });

  it('a menu that does not exist yet (302 to file_not_found.htm) is not-found with a location', async () => {
    const outcome = await client(replayFixtures()).getVoteMenu(120, 1, null);
    expect(outcome.kind).toBe('not-found');
    expect(outcome.kind === 'not-found' && outcome.location).toContain('file_not_found.htm');
  });

  it('a not-found outcome never resembles a fetched document (no `document` field at all)', async () => {
    const outcome = await client(replayFixtures()).getRollCallVote(119, 2, 999);
    expect('document' in outcome).toBe(false);
  });
});

describe('SenateGovClient: a 200 text/html page (outage) is never parsed as XML', () => {
  it('getRollCallVote rejects with HttpMissError when the body is HTML, not a schema-mismatch error', async () => {
    // Serve the recorded "roll-call-vote-not-available.htm" page's own body (a real 200 text/html
    // response) in place of a detail URL, to prove the client does not attempt to run it through
    // fast-xml-parser + zod: if it did, the zod parse would fail with HttpSchemaMismatchError
    // instead, and it would only fail AFTER wasting the parse. The htm fixture is recorded as a
    // bodiless 301 target elsewhere, so this constructs the HTML response directly instead.
    const html = '<html><body>Roll Call Vote Not Available</body></html>';
    const url = rollCallVoteUrl(119, 2, 244);
    const fetchHtml = () =>
      Promise.resolve(
        new Response(html, { status: 200, headers: { 'content-type': 'text/html' } }),
      );
    await expect(
      client(routeFetch(new Map([[url.href, fetchHtml]]), replayFixtures())).getRollCallVote(
        119,
        2,
        244,
      ),
    ).rejects.toBeInstanceOf(HttpMissError);
  });

  it('getVoteMenu equally refuses a 200 text/html body instead of returning a menu', async () => {
    const url = voteMenuUrl(119, 2);
    const fetchHtml = () =>
      Promise.resolve(
        new Response('<html>outage</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
      );
    await expect(
      client(routeFetch(new Map([[url.href, fetchHtml]]), replayFixtures())).getVoteMenu(
        119,
        2,
        null,
      ),
    ).rejects.toBeInstanceOf(HttpMissError);
  });

  it('sanity: the recorded not-available.htm fixture really is an HTML document, confirming the test double is realistic', () => {
    const body = readFixtureBody(
      new URL('https://www.senate.gov/legislative/roll-call-vote-not-available.htm'),
    );
    expect(body.toLowerCase()).toContain('<html');
  });
});

describe('SenateGovClient: getCvcMemberData follows the same not-found contract', () => {
  it('is unaffected by an unrelated 301 (sanity: the recorded exchange replays as fetched)', async () => {
    const outcome = await client(replayFixtures()).getCvcMemberData();
    expect(outcome.kind).toBe('fetched');
  });
});
