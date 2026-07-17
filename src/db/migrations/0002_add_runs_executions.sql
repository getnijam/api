CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_slug" text,
	"status" text DEFAULT 'running' NOT NULL,
	"environment" text,
	"commit_sha" text,
	"branch" text,
	"pr_number" integer,
	"repository" text,
	"author_email" text,
	"author_name" text,
	"ci_provider" text,
	"ci_run_id" text,
	"ci_run_url" text,
	"started_at" timestamp NOT NULL,
	"finished_at" timestamp,
	"stat_total" integer,
	"stat_passed" integer,
	"stat_failed" integer,
	"stat_skipped" integer,
	"stat_flaky" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "test_executions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"test_id" text NOT NULL,
	"title" text NOT NULL,
	"title_path" text[] NOT NULL,
	"file" text NOT NULL,
	"project_name" text,
	"status" text NOT NULL,
	"duration_ms" integer NOT NULL,
	"retry" integer NOT NULL,
	"error_message" text,
	"started_at" timestamp NOT NULL,
	"trace_object_key" text,
	"trace_size_bytes" integer,
	"trace_uploaded_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "test_executions" ADD CONSTRAINT "test_executions_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "runs_started_at_index" ON "runs" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "test_executions_run_id_index" ON "test_executions" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "test_executions_test_id_index" ON "test_executions" USING btree ("test_id");
