-- Merge SSO domains into the shared org_domains table. Verified rows keep their
-- verified_at, so existing SSO customers do not need to re-publish DNS (only the record
-- NAME changed for future verifications). If a domain already exists in org_domains (added
-- for auto-join), a VERIFIED SSO row WINS the conflict: it proved ownership via DNS, so it
-- (re)claims the domain, its org, and its verified_at, rather than silently dropping the
-- SSO verification (plain DO NOTHING would have, breaking SSO for that domain). An
-- unverified SSO row never overrides an existing row. auto_join is left untouched.
INSERT INTO "org_domains" ("org_id", "domain", "verified_at", "verification_token", "auto_join", "created_at")
SELECT "org_id", "domain", "verified_at", "verification_token", false, "created_at"
FROM "org_sso_domains"
ON CONFLICT ("domain") DO UPDATE SET
  "org_id" = CASE
    WHEN "org_domains"."verified_at" IS NULL AND EXCLUDED."verified_at" IS NOT NULL
    THEN EXCLUDED."org_id" ELSE "org_domains"."org_id" END,
  "verification_token" = CASE
    WHEN "org_domains"."verified_at" IS NULL AND EXCLUDED."verified_at" IS NOT NULL
    THEN EXCLUDED."verification_token" ELSE "org_domains"."verification_token" END,
  "verified_at" = COALESCE("org_domains"."verified_at", EXCLUDED."verified_at");
--> statement-breakpoint
DROP TABLE "org_sso_domains" CASCADE;
