import { defineConfig } from 'drizzle-kit';

/**
 * drizzle-kit configuration for `npm run -w @just-us/db generate`. Only migration generation is
 * used, so no database credentials are configured here; `src/migrate.ts` applies the committed
 * migrations with drizzle-orm's migrator and reads DATABASE_URL itself.
 */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/index.ts',
  out: './drizzle',
  strict: true,
  verbose: true,
});
