CREATE TYPE "public"."term_date_source" AS ENUM('derived', 'published');--> statement-breakpoint
ALTER TABLE "terms" ADD COLUMN "start_source" "term_date_source" DEFAULT 'derived' NOT NULL;--> statement-breakpoint
ALTER TABLE "terms" ADD COLUMN "end_source" "term_date_source" DEFAULT 'derived' NOT NULL;--> statement-breakpoint
ALTER TABLE "terms" ADD CONSTRAINT "terms_open_end_derived" CHECK ("terms"."end_on" is not null or "terms"."end_source" = 'derived');