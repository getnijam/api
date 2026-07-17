ALTER TABLE "projects" DROP CONSTRAINT "projects_owner_user_id_users_id_fk";
--> statement-breakpoint
DROP INDEX "projects_owner_user_id_index";--> statement-breakpoint
ALTER TABLE "projects" ALTER COLUMN "org_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "owner_user_id";
