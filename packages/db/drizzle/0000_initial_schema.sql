CREATE TYPE "public"."chamber" AS ENUM('house', 'senate');--> statement-breakpoint
CREATE TYPE "public"."digest_cadence" AS ENUM('weekly', 'monthly');--> statement-breakpoint
CREATE TYPE "public"."government_level" AS ENUM('federal', 'state');--> statement-breakpoint
CREATE TYPE "public"."issue_status" AS ENUM('draft', 'sending', 'sent', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."review_status" AS ENUM('unreviewed', 'auto_approved', 'pending_review', 'approved', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."run_status" AS ENUM('running', 'succeeded', 'failed');--> statement-breakpoint
CREATE TYPE "public"."send_status" AS ENUM('queued', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."source_system" AS ENUM('congress_gov', 'house_clerk', 'senate_gov', 'openstates', 'congress_legislators', 'census_geocoder', 'manual');--> statement-breakpoint
CREATE TYPE "public"."subscriber_status" AS ENUM('pending', 'active', 'unsubscribed', 'bounced', 'complained');--> statement-breakpoint
CREATE TYPE "public"."summary_generator" AS ENUM('llm', 'crs', 'human');--> statement-breakpoint
CREATE TYPE "public"."token_purpose" AS ENUM('confirm', 'manage');--> statement-breakpoint
CREATE TYPE "public"."vote_option" AS ENUM('yes', 'no', 'present', 'not_voting', 'excused', 'other');--> statement-breakpoint
CREATE TABLE "bill_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bill_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"acted_on" date NOT NULL,
	"acted_at" timestamp with time zone,
	"chamber" "chamber",
	"description" text NOT NULL,
	"classification" text[] DEFAULT '{}' NOT NULL,
	"source_key" text NOT NULL,
	"raw" jsonb,
	CONSTRAINT "bill_actions_bill_id_source_key_unique" UNIQUE("bill_id","source_key")
);
--> statement-breakpoint
CREATE TABLE "bill_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bill_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"source_key" text NOT NULL,
	"name" text NOT NULL,
	"published_on" date,
	"links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"text_url" text,
	"text_content" text,
	"text_sha256" text,
	"text_fetched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bill_versions_bill_id_source_key_unique" UNIQUE("bill_id","source_key")
);
--> statement-breakpoint
CREATE TABLE "bills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"level" "government_level" NOT NULL,
	"source" "source_system" NOT NULL,
	"source_id" text NOT NULL,
	"session_id" uuid NOT NULL,
	"chamber" "chamber" NOT NULL,
	"bill_type" text NOT NULL,
	"number" integer NOT NULL,
	"identifier" text NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"official_title" text,
	"policy_area" text,
	"subjects" text[] DEFAULT '{}' NOT NULL,
	"introduced_on" date,
	"latest_action_on" date,
	"latest_action_text" text,
	"status" text,
	"significance" smallint,
	"significance_source" text,
	"detail_fetched_at" timestamp with time zone,
	"source_url" text,
	"source_updated_at" timestamp with time zone,
	"raw" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bills_slug_unique" UNIQUE("slug"),
	CONSTRAINT "bills_source_source_id_unique" UNIQUE("source","source_id")
);
--> statement-breakpoint
CREATE TABLE "legislative_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"level" "government_level" NOT NULL,
	"identifier" text NOT NULL,
	"name" text NOT NULL,
	"classification" text DEFAULT 'regular' NOT NULL,
	"start_on" date,
	"end_on" date,
	"is_active" boolean DEFAULT false NOT NULL,
	"source_updated_at" timestamp with time zone,
	"raw" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "legislative_sessions_level_identifier_unique" UNIQUE("level","identifier")
);
--> statement-breakpoint
CREATE TABLE "sponsorships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bill_id" uuid NOT NULL,
	"legislator_id" uuid,
	"sponsor_name" text NOT NULL,
	"role" text NOT NULL,
	"is_primary" boolean NOT NULL,
	"chamber" "chamber",
	"sponsored_on" date,
	"withdrawn_on" date,
	"is_original_cosponsor" boolean,
	"source_key" text NOT NULL,
	CONSTRAINT "sponsorships_bill_id_source_key_unique" UNIQUE("bill_id","source_key")
);
--> statement-breakpoint
CREATE TABLE "ingest_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" "source_system" NOT NULL,
	"scope" text NOT NULL,
	"since" timestamp with time zone,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"status" "run_status" DEFAULT 'running' NOT NULL,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"watermark" timestamp with time zone,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "districts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"level" "government_level" NOT NULL,
	"chamber" "chamber" NOT NULL,
	"state" char(2) NOT NULL,
	"number" integer,
	"code" text NOT NULL,
	"census_geoid" text,
	"name" text NOT NULL,
	"cycle" text DEFAULT '2022' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "districts_code_cycle_unique" UNIQUE("code","cycle"),
	CONSTRAINT "districts_seat_unique" UNIQUE NULLS NOT DISTINCT("level","chamber","state","number","cycle")
);
--> statement-breakpoint
CREATE TABLE "legislator_identifiers" (
	"legislator_id" uuid NOT NULL,
	"scheme" text NOT NULL,
	"value" text NOT NULL,
	CONSTRAINT "legislator_identifiers_legislator_id_scheme_pk" PRIMARY KEY("legislator_id","scheme"),
	CONSTRAINT "legislator_identifiers_scheme_value_unique" UNIQUE("scheme","value")
);
--> statement-breakpoint
CREATE TABLE "legislators" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"level" "government_level" NOT NULL,
	"source" "source_system" NOT NULL,
	"source_id" text NOT NULL,
	"slug" text NOT NULL,
	"display_name" text NOT NULL,
	"given_name" text,
	"family_name" text,
	"party" text,
	"image_url" text,
	"website_url" text,
	"email" text,
	"is_active" boolean DEFAULT false NOT NULL,
	"source_url" text,
	"source_updated_at" timestamp with time zone,
	"raw" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "legislators_slug_unique" UNIQUE("slug"),
	CONSTRAINT "legislators_source_source_id_unique" UNIQUE("source","source_id")
);
--> statement-breakpoint
CREATE TABLE "terms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"legislator_id" uuid NOT NULL,
	"district_id" uuid NOT NULL,
	"chamber" "chamber" NOT NULL,
	"party" text,
	"start_on" date NOT NULL,
	"end_on" date,
	"source_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "terms_legislator_id_district_id_start_on_unique" UNIQUE("legislator_id","district_id","start_on")
);
--> statement-breakpoint
CREATE TABLE "digest_issues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cadence" "digest_cadence" NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"status" "issue_status" DEFAULT 'draft' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "digest_issues_cadence_period_start_unique" UNIQUE("cadence","period_start")
);
--> statement-breakpoint
CREATE TABLE "magic_link_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subscriber_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"purpose" "token_purpose" NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "magic_link_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "sends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"issue_id" uuid NOT NULL,
	"subscriber_id" uuid NOT NULL,
	"status" "send_status" DEFAULT 'queued' NOT NULL,
	"skip_reason" text,
	"provider" text,
	"provider_message_id" text,
	"content_sha256" text,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"error" text,
	CONSTRAINT "sends_issue_id_subscriber_id_unique" UNIQUE("issue_id","subscriber_id")
);
--> statement-breakpoint
CREATE TABLE "subscriber_districts" (
	"subscriber_id" uuid NOT NULL,
	"district_id" uuid NOT NULL,
	CONSTRAINT "subscriber_districts_subscriber_id_district_id_pk" PRIMARY KEY("subscriber_id","district_id")
);
--> statement-breakpoint
CREATE TABLE "subscribers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"status" "subscriber_status" DEFAULT 'pending' NOT NULL,
	"confirmed_at" timestamp with time zone,
	"unsubscribed_at" timestamp with time zone,
	"unsubscribe_token" text NOT NULL,
	"districts_resolved_at" timestamp with time zone,
	"district_cycle" text,
	"geocode_match_type" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscribers_unsubscribe_token_unique" UNIQUE("unsubscribe_token")
);
--> statement-breakpoint
CREATE TABLE "summaries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bill_version_id" uuid,
	"vote_id" uuid,
	"generator" "summary_generator" NOT NULL,
	"headline" text NOT NULL,
	"body_markdown" text NOT NULL,
	"structured" jsonb NOT NULL,
	"schema_version" smallint DEFAULT 1 NOT NULL,
	"model" text,
	"prompt_version" text,
	"input_sha256" text NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"review_status" "review_status" DEFAULT 'unreviewed' NOT NULL,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	"supersedes_id" uuid,
	"is_current" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "summaries_exactly_one_target_check" CHECK (num_nonnulls("summaries"."bill_version_id", "summaries"."vote_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "vote_positions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vote_id" uuid NOT NULL,
	"legislator_id" uuid,
	"voter_key" text NOT NULL,
	"voter_name" text NOT NULL,
	"option" "vote_option" NOT NULL,
	"raw_option" text NOT NULL,
	"party" text,
	CONSTRAINT "vote_positions_vote_id_voter_key_unique" UNIQUE("vote_id","voter_key")
);
--> statement-breakpoint
CREATE TABLE "votes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"level" "government_level" NOT NULL,
	"chamber" "chamber" NOT NULL,
	"source" "source_system" NOT NULL,
	"source_id" text NOT NULL,
	"session_id" uuid NOT NULL,
	"bill_id" uuid,
	"roll_call_number" integer,
	"congress_session" smallint,
	"voted_on" date NOT NULL,
	"voted_at" timestamp with time zone,
	"question" text NOT NULL,
	"motion_kind" text,
	"description" text,
	"motion_classification" text[] DEFAULT '{}' NOT NULL,
	"result" text NOT NULL,
	"passed" boolean,
	"majority_requirement" text,
	"yes_count" integer DEFAULT 0 NOT NULL,
	"no_count" integer DEFAULT 0 NOT NULL,
	"present_count" integer DEFAULT 0 NOT NULL,
	"not_voting_count" integer DEFAULT 0 NOT NULL,
	"document_type" text,
	"document_number" text,
	"documents" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"amendment_number" text,
	"significance" smallint,
	"significance_source" text,
	"source_url" text,
	"source_updated_at" timestamp with time zone,
	"content_sha256" text,
	"raw" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "votes_source_source_id_unique" UNIQUE("source","source_id")
);
--> statement-breakpoint
ALTER TABLE "bill_actions" ADD CONSTRAINT "bill_actions_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_versions" ADD CONSTRAINT "bill_versions_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_session_id_legislative_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."legislative_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sponsorships" ADD CONSTRAINT "sponsorships_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sponsorships" ADD CONSTRAINT "sponsorships_legislator_id_legislators_id_fk" FOREIGN KEY ("legislator_id") REFERENCES "public"."legislators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legislator_identifiers" ADD CONSTRAINT "legislator_identifiers_legislator_id_legislators_id_fk" FOREIGN KEY ("legislator_id") REFERENCES "public"."legislators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terms" ADD CONSTRAINT "terms_legislator_id_legislators_id_fk" FOREIGN KEY ("legislator_id") REFERENCES "public"."legislators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terms" ADD CONSTRAINT "terms_district_id_districts_id_fk" FOREIGN KEY ("district_id") REFERENCES "public"."districts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "magic_link_tokens" ADD CONSTRAINT "magic_link_tokens_subscriber_id_subscribers_id_fk" FOREIGN KEY ("subscriber_id") REFERENCES "public"."subscribers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sends" ADD CONSTRAINT "sends_issue_id_digest_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."digest_issues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sends" ADD CONSTRAINT "sends_subscriber_id_subscribers_id_fk" FOREIGN KEY ("subscriber_id") REFERENCES "public"."subscribers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriber_districts" ADD CONSTRAINT "subscriber_districts_subscriber_id_subscribers_id_fk" FOREIGN KEY ("subscriber_id") REFERENCES "public"."subscribers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriber_districts" ADD CONSTRAINT "subscriber_districts_district_id_districts_id_fk" FOREIGN KEY ("district_id") REFERENCES "public"."districts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "summaries" ADD CONSTRAINT "summaries_bill_version_id_bill_versions_id_fk" FOREIGN KEY ("bill_version_id") REFERENCES "public"."bill_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "summaries" ADD CONSTRAINT "summaries_vote_id_votes_id_fk" FOREIGN KEY ("vote_id") REFERENCES "public"."votes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "summaries" ADD CONSTRAINT "summaries_supersedes_id_summaries_id_fk" FOREIGN KEY ("supersedes_id") REFERENCES "public"."summaries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vote_positions" ADD CONSTRAINT "vote_positions_vote_id_votes_id_fk" FOREIGN KEY ("vote_id") REFERENCES "public"."votes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vote_positions" ADD CONSTRAINT "vote_positions_legislator_id_legislators_id_fk" FOREIGN KEY ("legislator_id") REFERENCES "public"."legislators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "votes" ADD CONSTRAINT "votes_session_id_legislative_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."legislative_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "votes" ADD CONSTRAINT "votes_bill_id_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bill_actions_date_idx" ON "bill_actions" USING btree ("acted_on");--> statement-breakpoint
CREATE INDEX "bills_session_idx" ON "bills" USING btree ("session_id","latest_action_on" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "bills_source_updated_idx" ON "bills" USING btree ("source_updated_at");--> statement-breakpoint
CREATE INDEX "sponsorships_legislator_idx" ON "sponsorships" USING btree ("legislator_id","sponsored_on" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "ingest_runs_scope_idx" ON "ingest_runs" USING btree ("scope","started_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "terms_current_idx" ON "terms" USING btree ("district_id") WHERE "terms"."end_on" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "subscribers_email_idx" ON "subscribers" USING btree (lower("email"));--> statement-breakpoint
CREATE UNIQUE INDEX "summaries_cache_idx" ON "summaries" USING btree ("bill_version_id","model","prompt_version","input_sha256") WHERE "summaries"."bill_version_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "summaries_current_bv_idx" ON "summaries" USING btree ("bill_version_id") WHERE "summaries"."is_current" and "summaries"."bill_version_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "summaries_current_vote_idx" ON "summaries" USING btree ("vote_id") WHERE "summaries"."is_current" and "summaries"."vote_id" is not null;--> statement-breakpoint
CREATE INDEX "summaries_review_queue_idx" ON "summaries" USING btree ("review_status","generated_at") WHERE "summaries"."review_status" = 'pending_review';--> statement-breakpoint
CREATE INDEX "vote_positions_legislator_idx" ON "vote_positions" USING btree ("legislator_id","vote_id");--> statement-breakpoint
CREATE INDEX "votes_bill_idx" ON "votes" USING btree ("bill_id");--> statement-breakpoint
CREATE INDEX "votes_date_idx" ON "votes" USING btree ("voted_on" DESC NULLS FIRST);