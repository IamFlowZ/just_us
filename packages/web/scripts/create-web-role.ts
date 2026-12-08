/**
 * `just web-role`: creates or updates the read-only login role named in WEB_DATABASE_URL, running
 * as DATABASE_URL's owner. Idempotent; re-run it after changing the password in .env. Prints the
 * role name, never the password or a connection string.
 */
import { createDatabase } from '@just-us/db';
import { loadEnvironment, postgresUrlSecret } from '@just-us/shared';
import { z } from 'zod';
import { runWebScript } from './run-web-script.js';
import { ensureWebLoginRole, parseWebLoginRole } from './web-login-role.js';

const webRoleEnvironmentSchema = z.object({
  DATABASE_URL: postgresUrlSecret('DATABASE_URL'),
  WEB_DATABASE_URL: postgresUrlSecret('WEB_DATABASE_URL'),
});

runWebScript(async () => {
  const environment = loadEnvironment(webRoleEnvironmentSchema);
  const credentials = parseWebLoginRole(
    environment.WEB_DATABASE_URL.reveal(),
    environment.DATABASE_URL.reveal(),
  );
  const owner = createDatabase({
    connectionString: environment.DATABASE_URL.reveal(),
    maxConnections: 1,
  });
  try {
    const client = await owner.pool.connect();
    try {
      const outcome = await ensureWebLoginRole(client, credentials);
      console.error(`web role ${credentials.roleName} ready (${outcome})`);
    } finally {
      client.release();
    }
  } finally {
    await owner.close();
  }
});
