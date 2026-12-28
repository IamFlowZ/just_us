/**
 * `just subscribe-role`: creates or updates the login role named in SUBSCRIBE_DATABASE_URL, running as
 * DATABASE_URL's owner, then connects as that role and asserts it has exactly the rights the subscribe
 * routes need. A bad grant fails here, at deploy, and not at the first visitor. Idempotent. Prints the
 * role name, never the password or a connection string.
 */
import { createDatabase } from '@just-us/db';
import { loadEnvironment, postgresUrlSecret } from '@just-us/shared';
import { z } from 'zod';
import { createSubscriberDatabase } from '../src/server/subscriber-database.js';
import { runWebScript } from './run-web-script.js';
import { ensureLoginRole, parseLoginRole, SUBSCRIBER_WRITER_LOGIN } from './web-login-role.js';

const subscribeRoleEnvironmentSchema = z.object({
  DATABASE_URL: postgresUrlSecret('DATABASE_URL'),
  SUBSCRIBE_DATABASE_URL: postgresUrlSecret('SUBSCRIBE_DATABASE_URL'),
});

runWebScript(async () => {
  const environment = loadEnvironment(subscribeRoleEnvironmentSchema);
  const credentials = parseLoginRole(
    SUBSCRIBER_WRITER_LOGIN,
    environment.SUBSCRIBE_DATABASE_URL.reveal(),
    environment.DATABASE_URL.reveal(),
  );
  const owner = createDatabase({
    connectionString: environment.DATABASE_URL.reveal(),
    maxConnections: 1,
  });
  try {
    const client = await owner.pool.connect();
    try {
      const outcome = await ensureLoginRole(client, credentials, SUBSCRIBER_WRITER_LOGIN);
      console.error(`subscribe role ${credentials.roleName} ready (${outcome})`);
    } finally {
      client.release();
    }
  } finally {
    await owner.close();
  }
  // Creating the pool runs the assertion. An idle-client error here would be a failed query too.
  const subscriber = await createSubscriberDatabase(
    environment.SUBSCRIBE_DATABASE_URL,
    () => undefined,
  );
  await subscriber.close();
});
