ALTER TABLE "org_invitations" ADD COLUMN "role" text DEFAULT 'member' NOT NULL;--> statement-breakpoint
ALTER TABLE "org_members" ADD COLUMN "role" text DEFAULT 'member' NOT NULL;--> statement-breakpoint
-- Backfill: the org creator becomes admin (everyone else stays 'member').
UPDATE "org_members" m SET "role" = 'admin'
FROM "orgs" o WHERE m."org_id" = o."id" AND o."created_by_user_id" = m."user_id";--> statement-breakpoint
-- Legacy orgs left with no admin (creator unknown or no longer a member) →
-- promote the oldest member, so every org keeps at least one admin.
UPDATE "org_members" SET "role" = 'admin' WHERE "id" IN (
  SELECT DISTINCT ON (om."org_id") om."id" FROM "org_members" om
  WHERE om."org_id" IN (
    SELECT "org_id" FROM "org_members" GROUP BY "org_id"
    HAVING COUNT(*) FILTER (WHERE "role" = 'admin') = 0
  ) ORDER BY om."org_id", om."created_at" ASC
);
