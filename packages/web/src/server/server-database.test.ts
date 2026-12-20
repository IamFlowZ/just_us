import { createDatabase } from '@just-us/db';
import { createLogger } from '@just-us/shared';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DATABASE_POOL_ERROR_MESSAGE,
  toDatabasePoolErrorRecord,
  writeDatabasePoolError,
} from './lookup/lookup-log.js';
import { attachPoolErrorListener } from './server-database.js';

/** A pool that never connects (nothing listens on port 1); only its event emitter is used. */
const handles: ReturnType<typeof createDatabase>[] = [];
function idlePool() {
  const handle = createDatabase({ connectionString: 'postgres://nobody:unused@127.0.0.1:1/none' });
  handles.push(handle);
  return handle.pool;
}

afterEach(async () => {
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
});

describe('the server pool error listener (review MAJOR 2)', () => {
  it('without a listener, an idle-client error would throw out of the emitter (and end the server)', () => {
    expect(() => idlePool().emit('error', new Error('terminating connection'))).toThrow(
      'terminating connection',
    );
  });

  it('with the listener, the error is logged in a closed vocabulary and the process carries on', () => {
    const lines: string[] = [];
    const logger = createLogger({
      level: 'trace',
      destination: { write: (line: string): void => void lines.push(line) },
    });
    const pool = idlePool();
    attachPoolErrorListener(pool, (error) => writeDatabasePoolError(logger, error));
    const error = Object.assign(
      new Error(
        'terminating connection due to administrator command; postgres://justus_web:secret@db/justus',
      ),
      { code: '57P01' },
    );
    expect(() => pool.emit('error', error)).not.toThrow();
    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(record).toMatchObject({
      level: 50,
      msg: DATABASE_POOL_ERROR_MESSAGE,
      errorName: 'Error',
      errorCode: '57P01',
    });
    expect(lines[0]).not.toContain('secret');
    expect(lines[0]).not.toContain('terminating');
  });

  it('describes non-errors too', () => {
    expect(toDatabasePoolErrorRecord('boom')).toEqual({ errorName: 'non-error', errorCode: null });
  });
});
