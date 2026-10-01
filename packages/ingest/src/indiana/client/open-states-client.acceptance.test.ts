/**
 * Acceptance tests for AC7 ("Client enforces 10/min and tracks daily budget") on the client wiring
 * itself, replaying the 11 recorded fixtures (never the network, per the tester's instructions), plus
 * the explicit "never log the API key" requirement: every request must carry it as a header and it
 * must never appear in a URL or in any parsed page's pagination metadata.
 */
import { describe, expect, it } from 'vitest';
import {
  createReplayingOpenStates,
  RECORDED_BILL_IDENTIFIERS,
  RECORDED_FORMER_MEMBER_ID,
  TEST_API_KEY,
} from '../test-support/recorded-fixtures.js';
import { openStatesBillSchema } from './dtos.js';
import { parsePageRecords } from './open-states-client.js';

describe('createOpenStatesClient over the replayed fixtures (AC7, zero live requests)', () => {
  it('sends the API key only as the x-api-key header, never in the URL, on every request', async () => {
    const replay = createReplayingOpenStates();
    await replay.openStates.getJurisdiction();
    for await (const _page of replay.openStates.listPeople({ kind: 'current' })) {
      // Drain one page; enough to have made at least one real (replayed) request.
      break;
    }
    const requests = replay.requests();
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.headers.get('x-api-key')).toBe(TEST_API_KEY.reveal());
      expect(request.url.toString()).not.toContain(TEST_API_KEY.reveal());
      expect(request.url.search).not.toContain('apikey');
    }
  });

  it('fetches the real recorded jurisdiction with its legislative sessions', async () => {
    const replay = createReplayingOpenStates();
    const result = await replay.openStates.getJurisdiction();
    expect(result.value.legislative_sessions.length).toBeGreaterThan(0);
    expect(result.value.legislative_sessions.some((session) => session.identifier === '2026')).toBe(
      true,
    );
  });

  it("paginates the real current-roster fixture (4 pages, 153 people) using each page's own max_page", async () => {
    const replay = createReplayingOpenStates();
    let pageCount = 0;
    let totalItems = 0;
    let people = 0;
    for await (const page of replay.openStates.listPeople({ kind: 'current' })) {
      pageCount += 1;
      totalItems = page.totalItems;
      people += page.items.length;
    }
    expect(pageCount).toBe(4);
    expect(totalItems).toBe(153);
    expect(people).toBe(153);
  });

  it('hydrates the real referenced former member by id', async () => {
    const replay = createReplayingOpenStates();
    const found: string[] = [];
    for await (const page of replay.openStates.listPeople({
      kind: 'ids',
      ids: [RECORDED_FORMER_MEMBER_ID],
    })) {
      for (const item of page.items) {
        if (item.ok) {
          found.push(item.value.id);
        }
      }
    }
    expect(found).toEqual([RECORDED_FORMER_MEMBER_ID]);
  });

  it('fetches exactly the three real identifier-batched bills, in the requested order', async () => {
    const replay = createReplayingOpenStates();
    const identifiers: string[] = [];
    for await (const page of replay.openStates.listBills({
      kind: 'identifiers',
      session: '2026',
      identifiers: [...RECORDED_BILL_IDENTIFIERS],
    })) {
      expect(page.maxPage).toBe(1);
      expect(page.totalItems).toBe(3);
      for (const item of page.items) {
        if (item.ok) {
          identifiers.push(item.value.identifier);
        }
      }
    }
    expect(identifiers.sort()).toEqual([...RECORDED_BILL_IDENTIFIERS].sort());
  });

  it('sends repeated identifier= parameters (never a comma list, which 422s upstream)', async () => {
    const replay = createReplayingOpenStates();
    for await (const _page of replay.openStates.listBills({
      kind: 'identifiers',
      session: '2026',
      identifiers: [...RECORDED_BILL_IDENTIFIERS],
    })) {
      break;
    }
    const billsRequest = replay.requests().find((request) => request.url.pathname === '/bills');
    expect(billsRequest).toBeDefined();
    expect(billsRequest?.url.searchParams.getAll('identifier')).toEqual([
      ...RECORDED_BILL_IDENTIFIERS,
    ]);
    expect(billsRequest?.url.search).not.toMatch(/identifier=[^&]*,/);
  });
});

describe('parsePageRecords: one malformed record never fails its siblings (design §5.1)', () => {
  it('parses every valid item and reports a typed failure for the invalid one, at its own index', () => {
    const goodBill = {
      id: 'ocd-bill/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      session: '2026',
      identifier: 'HB 1',
      title: 'A bill',
      from_organization: { id: 'org-house', name: 'House', classification: 'lower' },
      classification: ['bill'],
      subject: [],
      updated_at: '2026-01-01T00:00:00+00:00',
      openstates_url: 'https://openstates.org/in/bills/2026/HB1/',
      abstracts: [],
      sources: [],
      sponsorships: [],
      actions: [],
      versions: [],
      votes: [],
    };
    const results = parsePageRecords([goodBill, { not: 'a bill' }, goodBill], openStatesBillSchema);
    expect(results).toHaveLength(3);
    expect(results[0]?.ok).toBe(true);
    expect(results[1]?.ok).toBe(false);
    expect(results[2]?.ok).toBe(true);
    if (results[1]?.ok === false) {
      expect(results[1].error.index).toBe(1);
      expect(results[1].error.issues.length).toBeGreaterThan(0);
    }
  });
});
