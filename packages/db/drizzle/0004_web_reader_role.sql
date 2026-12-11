-- Custom migration (M2-04; numbered 0004 at merge, after M2-11's 0003): the read-only group role the web site reads through. Roles and grants
-- only; no table or column changes, so the Drizzle schema and snapshot are unchanged.
-- Roles are cluster-wide, so creation is guarded; grants are per database, set-semantics, and
-- idempotent. The login role (justus_web) is created by `just web-role`, never here: no password
-- lives in a migration.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'justus_web_reader') THEN
    CREATE ROLE justus_web_reader NOLOGIN;
  END IF;
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO justus_web_reader;
--> statement-breakpoint
GRANT SELECT ON ALL TABLES IN SCHEMA public TO justus_web_reader;
--> statement-breakpoint
-- Future tables created by the migrating role (the role running this statement) are readable by default.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO justus_web_reader;
--> statement-breakpoint
-- Private tables (TABLE_ACCESS in packages/db/src/schema/table-access.ts): never readable by the
-- web. A migration adding a private table must REVOKE likewise; table-access.test.ts checks this list.
REVOKE ALL ON subscribers, subscriber_districts, magic_link_tokens, digest_issues, sends FROM justus_web_reader;
