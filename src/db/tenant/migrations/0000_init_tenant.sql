CREATE TABLE "github_installations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"installation_id" text NOT NULL,
	"account_login" text NOT NULL,
	"account_type" text DEFAULT 'Organization' NOT NULL,
	"authed_by_user_id" uuid,
	"post_checks" boolean DEFAULT true NOT NULL,
	"post_comments" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'connected' NOT NULL,
	"last_error" text,
	"connected_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "github_installations_org_id_unique" UNIQUE("org_id")
);
--> statement-breakpoint
CREATE TABLE "project_github_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"branches" text[] DEFAULT '{}' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "project_github_settings_project_id_unique" UNIQUE("project_id")
);
--> statement-breakpoint
CREATE TABLE "project_slack_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"channel_id" text,
	"channel_name" text,
	"branches" text[] DEFAULT '{}' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "project_slack_settings_project_id_unique" UNIQUE("project_id")
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"icon" text,
	"color" text,
	"test_framework" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"had_failure" boolean DEFAULT false NOT NULL,
	"environment" text,
	"group_key" text,
	"shard_total" integer,
	"shards_reported" integer[] DEFAULT '{}' NOT NULL,
	"planned_total" integer,
	"planned_files" text[],
	"commit_sha" text,
	"branch" text,
	"pr_number" integer,
	"repository" text,
	"author_email" text,
	"author_name" text,
	"triggered_by" text,
	"ci_provider" text,
	"ci_run_id" text,
	"ci_run_url" text,
	"ci_run_attempt" integer,
	"partial_rerun" boolean DEFAULT false NOT NULL,
	"github_check_run_id" text,
	"github_comment_id" text,
	"started_at" timestamp NOT NULL,
	"finished_at" timestamp,
	"stat_total" integer,
	"stat_passed" integer,
	"stat_failed" integer,
	"stat_skipped" integer,
	"stat_flaky" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "runs_project_id_group_key_unique" UNIQUE("project_id","group_key")
);
--> statement-breakpoint
CREATE TABLE "slack_integrations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"slack_team_id" text NOT NULL,
	"slack_team_name" text NOT NULL,
	"bot_token_encrypted" text NOT NULL,
	"bot_user_id" text NOT NULL,
	"authed_by_user_id" uuid,
	"default_channel_id" text,
	"default_channel_name" text,
	"trigger_mode" text DEFAULT 'failflaky' NOT NULL,
	"detail_level" text DEFAULT 'compact' NOT NULL,
	"layout" text DEFAULT 'blockkit' NOT NULL,
	"status" text DEFAULT 'connected' NOT NULL,
	"last_error" text,
	"connected_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "slack_integrations_org_id_unique" UNIQUE("org_id")
);
--> statement-breakpoint
CREATE TABLE "spec_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"file" text NOT NULL,
	"content" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "spec_sources_run_id_file_unique" UNIQUE("run_id","file")
);
--> statement-breakpoint
CREATE TABLE "test_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"execution_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"object_key" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"name" text,
	"created_at" timestamp DEFAULT now() NOT NULL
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
	"shard_index" integer,
	"line" integer,
	"started_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "project_github_settings" ADD CONSTRAINT "project_github_settings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_slack_settings" ADD CONSTRAINT "project_slack_settings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spec_sources" ADD CONSTRAINT "spec_sources_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_attachments" ADD CONSTRAINT "test_attachments_execution_id_test_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "public"."test_executions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_executions" ADD CONSTRAINT "test_executions_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "github_installations_org_id_index" ON "github_installations" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "project_github_settings_project_id_index" ON "project_github_settings" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "project_slack_settings_project_id_index" ON "project_slack_settings" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "projects_org_id_index" ON "projects" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "runs_started_at_index" ON "runs" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "runs_project_id_index" ON "runs" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "runs_project_id_ci_run_id_index" ON "runs" USING btree ("project_id","ci_run_id");--> statement-breakpoint
CREATE INDEX "slack_integrations_org_id_index" ON "slack_integrations" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "test_attachments_execution_id_index" ON "test_attachments" USING btree ("execution_id");--> statement-breakpoint
CREATE INDEX "test_executions_run_id_index" ON "test_executions" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "test_executions_test_id_index" ON "test_executions" USING btree ("test_id");
