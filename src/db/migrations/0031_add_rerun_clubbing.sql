ALTER TABLE "runs" ADD COLUMN "ci_run_attempt" integer;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "partial_rerun" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "runs_project_id_ci_run_id_index" ON "runs" USING btree ("project_id","ci_run_id");
