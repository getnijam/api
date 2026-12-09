-- Single sign-on moved from a per-organization setting to instance configuration
-- (SSO_* env). Identities are now keyed by the provider's issuer instead of an org
-- connection, and remember the org they were auto-joined to. Nothing is dropped here:
-- connection_id stays (nullable, unreferenced) until the cleanup migration.
ALTER TABLE "sso_identities" DROP CONSTRAINT "sso_identities_connection_id_sub_unique";--> statement-breakpoint
ALTER TABLE "sso_identities" DROP CONSTRAINT "sso_identities_connection_id_org_sso_connections_id_fk";
--> statement-breakpoint
ALTER TABLE "sso_identities" ALTER COLUMN "connection_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "sso_identities" ADD COLUMN "issuer" text;--> statement-breakpoint
-- Backfill the issuer from the connection each link was made through, without trailing
-- slashes (the same normalization the API applies to SSO_ISSUER_URL).
UPDATE "sso_identities" AS i
SET "issuer" = regexp_replace(btrim(c."issuer_url"), '/+$', '')
FROM "org_sso_connections" AS c
WHERE c."id" = i."connection_id";--> statement-breakpoint
-- A link with no connection behind it cannot be matched to a provider again.
DELETE FROM "sso_identities" WHERE "issuer" IS NULL;--> statement-breakpoint
-- The same person linked through two organizations that used one provider: keep the
-- oldest link.
DELETE FROM "sso_identities" AS a
USING "sso_identities" AS b
WHERE a."issuer" = b."issuer"
  AND a."sub" = b."sub"
  AND (a."created_at", a."id") > (b."created_at", b."id");--> statement-breakpoint
ALTER TABLE "sso_identities" ALTER COLUMN "issuer" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "sso_identities" ADD COLUMN "auto_joined_org_id" uuid;--> statement-breakpoint
ALTER TABLE "sso_identities" ADD CONSTRAINT "sso_identities_auto_joined_org_id_orgs_id_fk" FOREIGN KEY ("auto_joined_org_id") REFERENCES "public"."orgs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sso_identities" ADD CONSTRAINT "sso_identities_issuer_sub_unique" UNIQUE("issuer","sub");
