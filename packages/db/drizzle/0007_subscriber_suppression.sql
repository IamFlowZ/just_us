ALTER TYPE "public"."send_status" ADD VALUE 'unknown' BEFORE 'skipped';--> statement-breakpoint
ALTER TABLE "magic_link_tokens" ADD COLUMN "district_ids" uuid[];--> statement-breakpoint
ALTER TABLE "magic_link_tokens" ADD COLUMN "district_cycle" text;--> statement-breakpoint
ALTER TABLE "sends" ADD COLUMN "claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscribers" ADD COLUMN "suppression_reason" text;--> statement-breakpoint
ALTER TABLE "subscribers" ADD COLUMN "suppressed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "magic_link_tokens" ADD CONSTRAINT "magic_link_tokens_confirm_has_districts" CHECK ("magic_link_tokens"."purpose" <> 'confirm' or ("magic_link_tokens"."district_ids" is not null and cardinality("magic_link_tokens"."district_ids") = 4 and "magic_link_tokens"."district_cycle" is not null));--> statement-breakpoint
-- By hand (M4-02), as migration 0004 does for the reader: the group role the subscribe and webhook routes write
-- through. Roles are cluster-wide, so creation is guarded; `just subscribe-role` creates the login that joins it
-- (no password in a migration). No DELETE: Postgres cannot limit it to some rows, so the purge runs as the owner.
-- The tables must equal SUBSCRIBER_WRITER_TABLES (packages/db/src/schema/table-access.ts); a test compares them.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'justus_subscriber_writer') THEN
    CREATE ROLE justus_subscriber_writer NOLOGIN;
  END IF;
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO justus_subscriber_writer;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON subscribers, subscriber_districts, magic_link_tokens TO justus_subscriber_writer;
