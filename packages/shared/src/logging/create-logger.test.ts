import { describe, expect, it } from 'vitest';
import { createSecret } from '../env/secret.js';
import { JustUsError } from '../errors/just-us-error.js';
import { createLogger, NON_ERROR_TYPE, serializeError } from './create-logger.js';
import {
  isLocationKey,
  REDACTED_ADDRESS_PLACEHOLDER,
  redactSerializedLogLine,
} from './redaction.js';
import { assertLinearLineRedaction } from './testing/linear-work.js';

/** A parsed log line; the declared keys are the ones these tests read. */
interface LoggedRecord {
  readonly level?: unknown;
  readonly time?: unknown;
  readonly msg?: unknown;
  readonly err?: unknown;
  readonly key?: unknown;
  readonly nested?: unknown;
  readonly [field: string]: unknown;
}

/** A serialised error as it appears under `err`. */
interface LoggedError {
  readonly type?: unknown;
  readonly code?: unknown;
  readonly message?: unknown;
  readonly stack?: unknown;
  readonly context?: unknown;
  readonly cause?: unknown;
}

interface CapturedLines {
  readonly destination: { readonly write: (line: string) => void };
  readonly records: () => readonly LoggedRecord[];
  readonly raw: () => string;
}

/** Every key at any depth of a parsed log record. */
function collectKeys(value: unknown): readonly string[] {
  if (Array.isArray(value)) {
    return value.flatMap(collectKeys);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, entry]) => [key, ...collectKeys(entry)]);
  }
  return [];
}

/** The serialised error of a record, failing the test when it is absent. */
function loggedError(record: LoggedRecord | undefined): LoggedError {
  const value = record?.err;
  if (typeof value !== 'object' || value === null) {
    throw new Error('expected an err object on the log record');
  }
  return value;
}

function captureLines(): CapturedLines {
  const lines: string[] = [];
  return {
    destination: { write: (line: string): void => void lines.push(line) },
    records: () => lines.map((line) => JSON.parse(line) as LoggedRecord),
    raw: () => lines.join(''),
  };
}

describe('createLogger redaction (AC: never a field named address, never an address-shaped value)', () => {
  it('drops address-like keys anywhere and scrubs the message', () => {
    const captured = captureLines();
    const logger = createLogger({ destination: captured.destination });
    logger.info(
      {
        address: '200 W Washington St',
        nested: { street: 'Washington', deeper: { zip: '46204' } },
      },
      'resolving 200 W Washington St, Indianapolis, IN 46204',
    );
    const [record] = captured.records();
    expect(record).toMatchObject({ level: 30, msg: `resolving ${REDACTED_ADDRESS_PLACEHOLDER}` });
    expect(record?.nested).toEqual({ deeper: {} });
    expect(collectKeys(captured.records()).filter(isLocationKey)).toEqual([]);
    expect(captured.raw()).not.toMatch(/Washington|46204/i);
  });

  it('scrubs an address used as a key, at the top level and nested', () => {
    const captured = captureLines();
    const logger = createLogger({ destination: captured.destination });
    logger.info(
      {
        '101 W Ohio St': 'first',
        cache: { '200 W Washington St, Indianapolis, IN 46204': { hits: 1 } },
      },
      'cache stats',
    );
    const [record] = captured.records();
    expect(record).toMatchObject({
      [REDACTED_ADDRESS_PLACEHOLDER]: 'first',
      cache: { [REDACTED_ADDRESS_PLACEHOLDER]: { hits: 1 } },
      msg: 'cache stats',
    });
    expect(captured.raw()).not.toMatch(/Washington|Ohio|46204/i);
  });

  it('removes child bindings that bypass pino formatters and logMethod hooks', () => {
    const captured = captureLines();
    const logger = createLogger({ destination: captured.destination }).child({
      address: '101 w ohio st',
      requestId: 'r-1',
    });
    logger.warn({ matchedAddress: '101 W OHIO ST, INDIANAPOLIS, IN, 46204' }, 'lookup done');
    const [record] = captured.records();
    expect(record).toMatchObject({ requestId: 'r-1', msg: 'lookup done' });
    expect(collectKeys(captured.records()).filter(isLocationKey)).toEqual([]);
    expect(captured.raw()).not.toMatch(/ohio/i);
  });

  it('scrubs error messages and stacks and keeps JustUsError code and context', () => {
    const captured = captureLines();
    const logger = createLogger({ destination: captured.destination });
    const error = new JustUsError({
      code: 'EXAMPLE_FAILED',
      message: 'boom at 101 W Ohio St',
      context: { endpoint: 'GET https://geocoding.geo.census.gov/geocoder', address: 'x' },
      cause: new TypeError('fetch failed'),
    });
    logger.error({ err: error }, 'lookup failed');
    const [record] = captured.records();
    const serialized = loggedError(record);
    expect(serialized.type).toBe('JustUsError');
    expect(serialized.code).toBe('EXAMPLE_FAILED');
    expect(serialized.message).toBe(`boom at ${REDACTED_ADDRESS_PLACEHOLDER}`);
    expect(serialized.stack).toContain(`boom at ${REDACTED_ADDRESS_PLACEHOLDER}`);
    expect(serialized.context).toEqual({
      endpoint: 'GET https://geocoding.geo.census.gov/geocoder',
    });
    expect(serialized.cause).toMatchObject({ type: 'TypeError', message: 'fetch failed' });
    expect(collectKeys(captured.records()).filter(isLocationKey)).toEqual([]);
    expect(captured.raw()).not.toMatch(/ohio/i);
  });

  it('serialises an Error passed as the only argument through the same path', () => {
    const captured = captureLines();
    createLogger({ destination: captured.destination }).error(new Error('at 1 Main St'));
    const [record] = captured.records();
    expect(record?.msg).toBe(`at ${REDACTED_ADDRESS_PLACEHOLDER}`);
    expect(loggedError(record).message).toBe(`at ${REDACTED_ADDRESS_PLACEHOLDER}`);
  });

  it('prints Secrets as placeholders', () => {
    const captured = captureLines();
    const logger = createLogger({ destination: captured.destination });
    logger.info({ key: createSecret('CONGRESS_API_KEY', 'k-123') }, 'configured');
    expect(captured.records()[0]?.key).toBe('[redacted CONGRESS_API_KEY]');
    expect(captured.raw()).not.toContain('k-123');
  });
});

/**
 * The cost of the log hook, asserted in counted operations rather than milliseconds (M2-20): a
 * wall-clock budget failed whenever the machine was busy. `just bench-logging` prints the
 * milliseconds.
 */
describe('createLogger redaction cost', () => {
  /** Every key scrubs to the placeholder, so all but the first are numbered. */
  const SAME_TEXT_KEY_COUNT = 20_000;

  it('logs 20,000 keys that scrub to the same text in linear work, keeping every value', () => {
    const captured = captureLines();
    const logger = createLogger({ destination: captured.destination });
    const addressKeyedRecord = Object.fromEntries(
      Array.from({ length: SAME_TEXT_KEY_COUNT }, (_, index) => [`${index + 1} Main St`, index]),
    );
    logger.info(addressKeyedRecord, 'address-keyed cache');
    // The logger's hook is redactSerializedLogLine; metered here on the line pino serialises for this
    // call. Numbering that restarted at `(2)` for every duplicate tried about 200 million spellings
    // (over 30 s); each duplicate now tries exactly one.
    const serialisedLine = JSON.stringify({ ...addressKeyedRecord, msg: 'address-keyed cache' });
    const work = assertLinearLineRedaction(redactSerializedLogLine, serialisedLine);
    expect(work['duplicate-key-probe']).toBe(SAME_TEXT_KEY_COUNT - 1);
    const [logged] = captured.records();
    const placeholderKeys = Object.keys(logged ?? {}).filter((key) =>
      key.startsWith(REDACTED_ADDRESS_PLACEHOLDER),
    );
    expect(placeholderKeys.length).toBe(SAME_TEXT_KEY_COUNT);
    expect(logged?.[REDACTED_ADDRESS_PLACEHOLDER]).toBe(0);
    expect(logged?.[`${REDACTED_ADDRESS_PLACEHOLDER} (${SAME_TEXT_KEY_COUNT})`]).toBe(
      SAME_TEXT_KEY_COUNT - 1,
    );
    expect(captured.raw().includes('Main St')).toBe(false);
  });
});

describe('createLogger options', () => {
  it('honours the level, ISO timestamps, bindings, and no pid/hostname', () => {
    const captured = captureLines();
    const logger = createLogger({
      destination: captured.destination,
      level: 'warn',
      bindings: { component: 'ingest' },
    });
    logger.info('dropped');
    logger.warn('kept');
    const records = captured.records();
    expect(records).toHaveLength(1);
    const [record] = records;
    expect(record).toMatchObject({ level: 40, component: 'ingest', msg: 'kept' });
    expect(record?.time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(record).not.toHaveProperty('pid');
    expect(record).not.toHaveProperty('hostname');
  });

  it('writes JSON to an explicit destination even when pretty or stderr is requested', () => {
    const captured = captureLines();
    createLogger({ destination: captured.destination, pretty: true, stream: 'stderr' }).info('x');
    expect(captured.records()[0]).toMatchObject({ msg: 'x' });
  });

  it('builds stdout/stderr loggers in both JSON and pretty modes without writing', () => {
    for (const stream of ['stdout', 'stderr'] as const) {
      for (const pretty of [true, false]) {
        const logger = createLogger({ stream, pretty, level: 'silent' });
        expect(logger.level).toBe('silent');
      }
    }
  });
});

describe('serializeError', () => {
  it('serialises plain errors with their string code and cause chain', () => {
    const cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), {
      code: 'ECONNREFUSED',
    });
    const serialized = serializeError(new TypeError('fetch failed', { cause }));
    expect(serialized).toMatchObject({
      type: 'TypeError',
      message: 'fetch failed',
      cause: { type: 'Error', code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:443' },
    });
    expect(serialized).not.toHaveProperty('context');
  });

  it('describes non-errors, including values without a toString', () => {
    expect(serializeError('plain')).toEqual({ type: NON_ERROR_TYPE, message: 'plain' });
    expect(serializeError(Object.create(null))).toEqual({
      type: NON_ERROR_TYPE,
      message: '[object Object]',
    });
  });

  it('terminates on a cyclic cause chain', () => {
    const first = new Error('first');
    const second = new Error('second', { cause: first });
    Object.defineProperty(first, 'cause', { value: second });
    let depth = 0;
    let current: unknown = serializeError(first);
    while (typeof current === 'object' && current !== null && 'cause' in current) {
      depth += 1;
      current = current.cause;
    }
    expect(depth).toBeLessThanOrEqual(8);
  });
});
