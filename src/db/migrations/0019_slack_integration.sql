CREATE TABLE "project_slack_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"channel_id" text,
	"channel_name" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "project_slack_settings_project_id_unique" UNIQUE("project_id")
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
ALTER TABLE "project_slack_settings" ADD CONSTRAINT "project_slack_settings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_integrations" ADD CONSTRAINT "slack_integrations_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_integrations" ADD CONSTRAINT "slack_integrations_authed_by_user_id_users_id_fk" FOREIGN KEY ("authed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_slack_settings_project_id_index" ON "project_slack_settings" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "slack_integrations_org_id_index" ON "slack_integrations" USING btree ("org_id");
