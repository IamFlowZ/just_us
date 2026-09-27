import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { JustUsError, SHARED_ERROR_CODES } from '../errors/just-us-error.js';
import { createLogger, NON_ERROR_TYPE, serializeError } from './create-logger.js';

/** Captures every write() call as a UTF-8 string; pino's `destination` option accepts any such sink. */
function createCapturingDestination(): {
  readonly write: (chunk: string) => boolean;
  lines(): readonly string[];
} {
  const chunks: string[] = [];
  return {
    write: (chunk: string): boolean => {
      chunks.push(chunk);
      return true;
    },
    lines: (): readonly string[] =>
      chunks
        .join('')
        .split('\n')
        .filter((line) => line.length > 0),
  };
}

function parsedLines(
  destination: ReturnType<typeof createCapturingDestination>,
): readonly Record<string, unknown>[] {
  return destination.lines().map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('createLogger — redaction end to end (acceptance: never a location field or address-shaped value)', () => {
  it('drops a top-level address field and scrubs an address out of msg', () => {
    const destination = createCapturingDestination();
    const logger = createLogger({ destination });
    logger.info(
      { address: '200 W Washington St' },
      'resolved 200 W Washington St, Indianapolis, IN 46204',
    );
    const [line] = parsedLines(destination);
    expect(line).not.toHaveProperty('address');
    expect(line?.['msg']).toBe('resolved [redacted-address]');
  });

  it('drops nested location keys at any depth in the merge object', () => {
    const destination = createCapturingDestination();
    const logger = createLogger({ destination });
    logger.info({ nested: { deeper: { street: 'Main St', ok: true } } }, 'fine');
    const [line] = parsedLines(destination);
    expect(line?.['nested']).toEqual({ deeper: { ok: true } });
  });

  it('redacts fields on child-logger bindings, which bypass pino formatters but not hooks.streamWrite', () => {
    const destination = createCapturingDestination();
    const logger = createLogger({ destination }).child({ address: '1 Leak St', component: 'geo' });
    logger.info('lookup complete');
    const [line] = parsedLines(destination);
    expect(line).not.toHaveProperty('address');
    expect(line?.['component']).toBe('geo');
  });

  it('scrubs an address out of a thrown Error message and stack', () => {
    const destination = createCapturingDestination();
    const logger = createLogger({ destination });
    logger.error({ err: new Error('boom at 101 W Ohio St') }, 'lookup failed');
    const [line] = parsedLines(destination);
    const err = line?.['err'] as Record<string, unknown>;
    expect(err['message']).toBe('boom at [redacted-address]');
    expect(String(err['stack'])).not.toContain('Ohio St');
  });

  it('preserves JustUsError-specific fields (code, context) alongside redaction', () => {
    const destination = createCapturingDestination();
    const logger = createLogger({ destination });
    const error = new JustUsError({
      code: SHARED_ERROR_CODES.HTTP_STATUS,
      message: 'GET https://api.congress.gov/v3/member returned HTTP 500',
      context: { endpoint: 'GET https://api.congress.gov/v3/member', status: 500 },
    });
    logger.error({ err: error }, 'request failed');
    const [line] = parsedLines(destination);
    const err = line?.['err'] as Record<string, unknown>;
    expect(err['type']).toBe('JustUsError');
    expect(err['code']).toBe('HTTP_STATUS');
    expect(err['context']).toEqual({
      endpoint: 'GET https://api.congress.gov/v3/member',
      status: 500,
    });
  });
});

describe('createLogger — level, destination, and pretty', () => {
  it('honours the configured level (a lower-priority call is dropped)', () => {
    const destination = createCapturingDestination();
    const logger = createLogger({ destination, level: 'error' });
    logger.info('should not appear');
    logger.error('should appear');
    const lines = parsedLines(destination);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.['msg']).toBe('should appear');
  });

  it('writes structured JSON, one object per line', () => {
    const destination = createCapturingDestination();
    const logger = createLogger({ destination });
    logger.info({ count: 3 }, 'listed members');
    logger.info({ count: 4 }, 'listed again');
    const lines = parsedLines(destination);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ count: 3, msg: 'listed members' });
    expect(lines[1]).toMatchObject({ count: 4, msg: 'listed again' });
  });

  it('an explicit destination wins over `pretty` (still JSON, never colorized text)', () => {
    const destination = createCapturingDestination();
    const logger = createLogger({ destination, pretty: true });
    logger.info('plain json expected');
    const [rawLine] = destination.lines();
    expect(() => JSON.parse(rawLine ?? '')).not.toThrow();
  });

  it('applies bindings supplied at creation to every line', () => {
    const destination = createCapturingDestination();
    const logger = createLogger({ destination, bindings: { component: 'ingest' } });
    logger.info('started');
    const [line] = parsedLines(destination);
    expect(line?.['component']).toBe('ingest');
  });

  it('uses ISO timestamps and omits pid/hostname (base: null)', () => {
    const destination = createCapturingDestination();
    const logger = createLogger({ destination });
    logger.info('hello');
    const [line] = parsedLines(destination);
    expect(line).not.toHaveProperty('pid');
    expect(line).not.toHaveProperty('hostname');
    expect(typeof line?.['time']).toBe('string');
    expect(() => new Date(line?.['time'] as string).toISOString()).not.toThrow();
  });
});

describe('serializeError', () => {
  it('serializes a non-Error thrown value distinctly', () => {
    expect(serializeError('just a string')).toEqual({
      type: NON_ERROR_TYPE,
      message: 'just a string',
    });
  });

  it('serializes a plain Error with its name, message and stack, no code or context', () => {
    const serialized = serializeError(new TypeError('bad input'));
    expect(serialized.type).toBe('TypeError');
    expect(serialized.message).toBe('bad input');
    expect(serialized.code).toBeUndefined();
    expect(serialized.context).toBeUndefined();
    expect(serialized.stack).toBeDefined();
  });

  it('carries a string .code from a Node-style system error', () => {
    const nodeError = Object.assign(new Error('connect failed'), { code: 'ECONNRESET' });
    expect(serializeError(nodeError).code).toBe('ECONNRESET');
  });

  it('recurses through a cause chain', () => {
    const root = new Error('root cause');
    const wrapped = new Error('wrapper', { cause: root });
    const serialized = serializeError(wrapped);
    expect(serialized.cause?.message).toBe('root cause');
  });
});

describe('createLogger({ stream: "stderr" }) — CLIs keep stdout for data (M1-07 addendum)', () => {
  it('writes to the process stderr file descriptor, never stdout', () => {
    // pino's `destination({ dest: 2, sync: true })` writes to the raw file descriptor, bypassing
    // process.stdout/stderr.write at the JS level, so this is verified end to end in a subprocess.
    const modulePath = fileURLToPath(new URL('./create-logger.js', import.meta.url));
    const script = [
      `import { createLogger } from ${JSON.stringify(modulePath)};`,
      "const logger = createLogger({ stream: 'stderr' });",
      "logger.info('stderr-only-marker-line');",
    ].join('\n');
    const result = spawnSync(
      process.execPath,
      ['--conditions=development', '--import', 'tsx', '--input-type=module', '--eval', script],
      { encoding: 'utf8', timeout: 15_000 },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('stderr-only-marker-line');
  });
});
