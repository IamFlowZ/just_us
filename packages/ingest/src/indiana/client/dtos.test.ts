import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordedExchangeSchema } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import {
  CLIENT_FIXTURES_DIRECTORY,
  RECORDED_FORMER_MEMBER_ID,
  recordedBill,
  recordedCurrentPeople,
  recordedReferencedPeople,
} from '../test-support/recorded-fixtures.js';
import {
  openStatesBillSchema,
  openStatesInstantSchema,
  openStatesJurisdictionSchema,
  openStatesPageEnvelopeSchema,
  openStatesPersonSchema,
} from './dtos.js';

interface RecordedBody {
  readonly file: string;
  readonly pathname: string;
  readonly body: unknown;
}

const RECORDED_BODIES: readonly RecordedBody[] = readdirSync(CLIENT_FIXTURES_DIRECTORY)
  .filter((file) => file.endsWith('.json'))
  .map((file) => {
    const exchange = recordedExchangeSchema.parse(
      JSON.parse(readFileSync(join(CLIENT_FIXTURES_DIRECTORY, file), 'utf8')),
    );
    return {
      file,
      pathname: new URL(exchange.request.url).pathname,
      body: JSON.parse(exchange.response.body),
    };
  });

/** A deep copy of a recorded JSON value, for synthetic variants. */
function copyOf<T>(value: T): T {
  return structuredClone(value);
}

function rawRecordedBill(identifier: string): Record<string, unknown> {
  const page = RECORDED_BODIES.find(
    (recorded) =>
      recorded.pathname === '/bills' &&
      openStatesPageEnvelopeSchema
        .parse(recorded.body)
        .results.some(
          (bill) =>
            typeof bill === 'object' &&
            bill !== null &&
            'identifier' in bill &&
            bill.identifier === identifier,
        ),
  );
  const bill = openStatesPageEnvelopeSchema
    .parse(page?.body)
    .results.find(
      (candidate) =>
        typeof candidate === 'object' &&
        candidate !== null &&
        'identifier' in candidate &&
        candidate.identifier === identifier,
    );
  if (typeof bill !== 'object' || bill === null) {
    throw new Error(`no recorded bill ${identifier}`);
  }
  return copyOf(bill as Record<string, unknown>);
}

describe('Open States DTOs against the exchanges recorded on 2026-09-27', () => {
  it('parse every recorded exchange: jurisdiction, 4 people pages, the id page, 6 bills pages', () => {
    const parsedCounts = RECORDED_BODIES.map((recorded) => {
      if (recorded.pathname.startsWith('/jurisdictions/')) {
        return openStatesJurisdictionSchema.parse(recorded.body).legislative_sessions.length;
      }
      const envelope = openStatesPageEnvelopeSchema.parse(recorded.body);
      const schema =
        recorded.pathname === '/people' ? openStatesPersonSchema : openStatesBillSchema;
      for (const result of envelope.results) {
        expect(schema.safeParse(result).success, recorded.file).toBe(true);
      }
      return envelope.results.length;
    });
    // 11 recorded on 2026-09-27, plus the M2-11 digest edge page recorded on 2026-12-08.
    expect(RECORDED_BODIES).toHaveLength(12);
    expect(parsedCounts.reduce((sum, count) => sum + count, 0)).toBeGreaterThan(150);
  });

  it('accept omitted nullable fields: a position without `voter` and a person without current_role', () => {
    const rollCall231 = recordedBill('HB 1065').votes.find((vote) =>
      vote.sources.some((source) => source.url.endsWith('HB1065.231_S.pdf')),
    );
    const jacksonL = rollCall231?.votes.find((position) => position.voter_name === 'Jackson, L');
    expect(jacksonL).toBeDefined();
    expect(jacksonL?.voter).toBeUndefined();
    const [zay] = recordedReferencedPeople();
    expect(zay?.id).toBe(RECORDED_FORMER_MEMBER_ID);
    expect(zay?.current_role).toBeUndefined();
    expect(zay?.other_names.map((otherName) => otherName.name)).toEqual([
      'A. Zay',
      'A.R. Zay',
      'Zay, A.',
    ]);
  });

  it('reject a bill whose votes include was not honoured (synthetic: votes removed)', () => {
    const bill = rawRecordedBill('HB 1065');
    Reflect.deleteProperty(bill, 'votes');
    const parsed = openStatesBillSchema.safeParse(bill);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toContain('votes');
  });

  it('reject a person whose other_names include was not honoured (synthetic)', () => {
    const [hunley] = RECORDED_BODIES.filter((recorded) => recorded.pathname === '/people')
      .flatMap((recorded) => openStatesPageEnvelopeSchema.parse(recorded.body).results)
      .filter(
        (person): person is Record<string, unknown> =>
          typeof person === 'object' &&
          person !== null &&
          'name' in person &&
          person.name === 'Andrea Hunley',
      );
    const withoutAliases = copyOf(hunley ?? {});
    Reflect.deleteProperty(withoutAliases, 'other_names');
    expect(openStatesPersonSchema.safeParse(withoutAliases).success).toBe(false);
  });

  it('turn a numeric district into a string (synthetic: Hunley with district 46 as a number)', () => {
    const hunley = recordedCurrentPeople().find((person) => person.name === 'Andrea Hunley');
    expect(hunley?.current_role?.district).toBe('46');
    const numeric = { ...copyOf(hunley), current_role: { ...hunley?.current_role, district: 46 } };
    expect(openStatesPersonSchema.parse(numeric).current_role?.district).toBe('46');
  });

  it('normalise updated_at to a UTC instant with millisecond precision', () => {
    const hunley = recordedCurrentPeople().find((person) => person.name === 'Andrea Hunley');
    expect(hunley?.updated_at).toBe('2026-01-31T00:41:38.808Z');
    expect(recordedBill('HB 1065').updated_at).toBe('2026-07-09T05:09:41.999Z');
    expect(openStatesInstantSchema.safeParse('not an instant').success).toBe(false);
  });

  it('keep upstream fields they do not model (objects are loose)', () => {
    expect(recordedBill('HB 1065')).toMatchObject({
      latest_action_description: 'House dissented from Senate amendments',
      first_action_date: '2025-12-05',
    });
  });
});
