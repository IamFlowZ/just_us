import { describe, expect, it } from 'vitest';
import {
  createDatabase,
  DEFAULT_CONNECTION_TIMEOUT_MILLIS,
  DEFAULT_MAX_CONNECTIONS,
} from './client.js';

// pg.Pool connects lazily, so constructing a handle performs no I/O.
const CONNECTION_STRING = 'postgres://nobody:nothing@localhost:1/never_connected';

describe('createDatabase pool options', () => {
  it('passes allowExitOnIdle and idleTimeoutMillis through to pg.Pool (M2-04)', async () => {
    const handle = createDatabase({
      connectionString: CONNECTION_STRING,
      maxConnections: 4,
      allowExitOnIdle: true,
      idleTimeoutMillis: 1_000,
    });
    try {
      expect(handle.pool.options).toMatchObject({
        max: 4,
        allowExitOnIdle: true,
        idleTimeoutMillis: 1_000,
      });
    } finally {
      await handle.close();
    }
  });

  it('leaves pg’s own defaults alone when the new options are absent', async () => {
    const handle = createDatabase({ connectionString: CONNECTION_STRING });
    try {
      expect(handle.pool.options.max).toBe(DEFAULT_MAX_CONNECTIONS);
      expect(handle.pool.options.connectionTimeoutMillis).toBe(DEFAULT_CONNECTION_TIMEOUT_MILLIS);
      expect(handle.pool.options.allowExitOnIdle).toBe(false);
      expect(handle.pool.options.idleTimeoutMillis).toBe(10_000);
    } finally {
      await handle.close();
    }
  });
});
