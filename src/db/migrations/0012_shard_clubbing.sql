ALTER TABLE "runs" ADD COLUMN "group_key" text;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "shard_total" integer;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "shards_reported" integer[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "test_executions" ADD COLUMN "shard_index" integer;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_project_id_group_key_unique" UNIQUE("project_id","group_key");
