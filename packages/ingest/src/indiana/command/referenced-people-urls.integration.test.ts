/**
 * M2-18 review (2): a refused URL on a former member hydrated by the bills step counts in the bills
 * run's `rejectedUrls`, like a refused URL on a bill. The recorded former member's image is replaced
 * with `javascript:alert(1)` in the test (never a fabricated file).
 */
import { legislators, seedAll } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { createFakeOpenStates } from '../test-support/fake-open-states.js';
import { runHarnessedIngest } from '../test-support/ingest-harness.js';
import {
  RECORDED_BILL_IDENTIFIERS,
  RECORDED_FORMER_MEMBER_ID,
  recordedBill,
  recordedCurrentPeople,
  recordedReferencedPeople,
} from '../test-support/recorded-fixtures.js';

const database = useTestDatabase();

beforeEach(async () => {
  await seedAll(database.db);
});

describe('bills step: rejected URLs on referenced people (M2-18 review)', () => {
  it('counts the former member’s refused image in rejectedUrls and stores no image', async () => {
    const referenced = recordedReferencedPeople().map((person) =>
      person.id === RECORDED_FORMER_MEMBER_ID
        ? { ...person, image: 'javascript:alert(1)' }
        : person,
    );
    const { report } = await runHarnessedIngest(database.db, {
      now: '2026-09-27T23:30:00.000Z',
      flags: { bill: [...RECORDED_BILL_IDENTIFIERS] },
      openStates: (meter) =>
        createFakeOpenStates(meter, {
          bills: () => [RECORDED_BILL_IDENTIFIERS.map((identifier) => recordedBill(identifier))],
          knownPeople: [...recordedCurrentPeople(), ...referenced],
        }).client,
    });
    expect(report.exitCode).toBe(0);
    expect(report.bills.counts).toMatchObject({ peopleHydrated: 1, rejectedUrls: 1 });
    const [former] = await database.db
      .select({ imageUrl: legislators.imageUrl })
      .from(legislators)
      .where(eq(legislators.sourceId, RECORDED_FORMER_MEMBER_ID));
    expect(former).toEqual({ imageUrl: null });
  });
});
