ALTER TABLE "org_usage_periods" ADD COLUMN "credit_units" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
-- Backfill: all existing usage predates multi-framework billing, so it's
-- Playwright-equivalent at 1 credit/test = 100 centicredits.
UPDATE "org_usage_periods" SET "credit_units" = "test_results" * 100;
