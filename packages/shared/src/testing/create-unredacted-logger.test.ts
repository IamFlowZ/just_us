import { describe, expect, expectTypeOf, it } from 'vitest';
import { createLogger } from '../logging/create-logger.js';
import { REDACTED_ADDRESS_PLACEHOLDER } from '../logging/redaction.js';
import {
  createUnredactedLogger,
  type UnredactedLoggerOptions,
} from './create-unredacted-logger.js';

/** A public building, never a resident's address. */
const STATEHOUSE = '200 W Washington St, Indianapolis, IN 46204';

function captureLines(): {
  readonly destination: { readonly write: (line: string) => void };
  readonly lines: () => readonly string[];
} {
  const lines: string[] = [];
  return {
    destination: { write: (line: string): void => void lines.push(line) },
    lines: () => [...lines],
  };
}

describe('createUnredactedLogger', () => {
  it('writes an address in msg and a location key unredacted, where createLogger redacts both', () => {
    const unredacted = captureLines();
    createUnredactedLogger({ destination: unredacted.destination }).info(
      { zip5: '46204' },
      `lookup for ${STATEHOUSE}`,
    );
    const redacted = captureLines();
    createLogger({ destination: redacted.destination }).info(
      { zip5: '46204' },
      `lookup for ${STATEHOUSE}`,
    );

    const [unredactedLine] = unredacted.lines();
    const [redactedLine] = redacted.lines();
    expect(JSON.parse(unredactedLine ?? '{}')).toMatchObject({
      level: 30,
      msg: `lookup for ${STATEHOUSE}`,
      zip5: '46204',
    });
    expect(redactedLine).toContain(REDACTED_ADDRESS_PLACEHOLDER);
    expect(redactedLine).not.toContain('zip5');
  });

  it('keeps createLogger’s configuration otherwise: level, bindings, ISO time, no pid or hostname', () => {
    const captured = captureLines();
    const logger = createUnredactedLogger({
      destination: captured.destination,
      level: 'debug',
      bindings: { component: 'lookup' },
    });
    logger.trace('hidden');
    logger.debug('shown');
    const records = captured.lines().map((line): unknown => JSON.parse(line));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ level: 20, component: 'lookup', msg: 'shown' });
    expect(records[0]).not.toHaveProperty('pid');
    expect(records[0]).not.toHaveProperty('hostname');
    const time = (records[0] as { readonly time?: unknown }).time;
    expect(typeof time === 'string' && !Number.isNaN(Date.parse(time))).toBe(true);
  });

  it('has no option that could choose a real stream', () => {
    expectTypeOf<keyof UnredactedLoggerOptions>().toEqualTypeOf<
      'destination' | 'level' | 'bindings'
    >();
    // @ts-expect-error: the destination is required.
    expect(() => createUnredactedLogger({})).toThrow(TypeError);
  });
});
