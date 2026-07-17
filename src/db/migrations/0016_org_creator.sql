ALTER TABLE "orgs" ADD COLUMN "created_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "orgs" ADD CONSTRAINT "orgs_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Backfill the creator for existing orgs as their earliest member (best-effort;
-- memberless orgs stay NULL). New orgs set created_by_user_id at creation time.
UPDATE "orgs" o SET "created_by_user_id" = (
	SELECT om."user_id" FROM "org_members" om
	WHERE om."org_id" = o."id"
	ORDER BY om."created_at" ASC
	LIMIT 1
) WHERE "created_by_user_id" IS NULL;
