ALTER TABLE "users" ADD COLUMN "last_org_id" uuid;
--> statement-breakpoint
ALTER TABLE "org_invitations" ADD COLUMN "rejected_at" timestamp;
