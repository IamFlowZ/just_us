/**
 * Child process for client-process-survival.integration.test.ts (M2-18 tester). Argument: `checked-out`
 * or `idle`. Kills the backend of one pooled client from a second connection and waits, so an
 * unhandled client `error` event would end the process with a non-zero exit code.
 */
import pg from 'pg';
import { createDatabase } from '../client.js';

const mode = process.argv[2];
const connectionString = process.env['TEST_DATABASE_URL'];
if (connectionString === undefined) {
  throw new Error('TEST_DATABASE_URL is required');
}
const handle = createDatabase({ connectionString, maxConnections: 2 });
const killer = new pg.Client({ connectionString });
await killer.connect();
const client = await handle.pool.connect();
const pid = (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]?.pid;
if (mode === 'idle') {
  client.release();
}
await killer.query('select pg_terminate_backend($1)', [pid]);
await new Promise((resolve) => setTimeout(resolve, 500));
if (mode === 'checked-out') {
  client.release(true);
}
await killer.end();
await handle.close();
process.stdout.write('SURVIVED\n');
