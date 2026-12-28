ALTER TYPE "public"."source_system" ADD VALUE 'access_log' BEFORE 'manual';--> statement-breakpoint
CREATE TABLE "page_view_log_files" (
	"file_name" text PRIMARY KEY NOT NULL,
	"line_count" integer NOT NULL,
	"folded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "page_views_daily" (
	"day" date NOT NULL,
	"page_type" text NOT NULL,
	"page_path" text DEFAULT '' NOT NULL,
	"status_class" text NOT NULL,
	"referrer_host" text DEFAULT '' NOT NULL,
	"view_count" integer NOT NULL,
	CONSTRAINT "page_views_daily_pk" PRIMARY KEY("day","page_type","page_path","status_class","referrer_host"),
	CONSTRAINT "page_views_daily_path_canonical" CHECK ("page_views_daily"."page_path" ~ '^(/[a-z0-9/-]*)?$'),
	CONSTRAINT "page_views_daily_status_class" CHECK ("page_views_daily"."status_class" in ('2xx', '3xx', '4xx', '5xx')),
	CONSTRAINT "page_views_daily_count_positive" CHECK ("page_views_daily"."view_count" > 0)
);
--> statement-breakpoint
-- By hand (M2-25): migration 0004 makes new tables readable by the web's role; these two are private.
REVOKE ALL ON page_views_daily, page_view_log_files FROM justus_web_reader;
