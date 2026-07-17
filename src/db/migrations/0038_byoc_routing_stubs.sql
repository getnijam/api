CREATE TABLE "github_installation_owners" (
	"installation_id" text PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_locations" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "run_locations" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "github_installation_owners" ADD CONSTRAINT "github_installation_owners_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_locations" ADD CONSTRAINT "project_locations_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_locations" ADD CONSTRAINT "run_locations_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "run_locations_project_id_index" ON "run_locations" USING btree ("project_id");--> statement-breakpoint
-- Backfill the routing stubs from all existing projects/runs. Every org today is
-- non-BYOC (its data is in this control DB), so a plain SELECT populates the index.
-- Without this, flat routes (GET /v1/runs/:id, project reads) would 404 for pre-Phase-2
-- data after deploy. Idempotent via ON CONFLICT. See plans/BYOC_PLAN.md.
INSERT INTO "project_locations" ("project_id", "org_id")
	SELECT "id", "org_id" FROM "projects"
	ON CONFLICT ("project_id") DO NOTHING;--> statement-breakpoint
INSERT INTO "run_locations" ("run_id", "project_id", "org_id")
	SELECT "r"."id", "r"."project_id", "p"."org_id"
	FROM "runs" "r" JOIN "projects" "p" ON "p"."id" = "r"."project_id"
	ON CONFLICT ("run_id") DO NOTHING;--> statement-breakpoint
INSERT INTO "github_installation_owners" ("installation_id", "org_id")
	SELECT "installation_id", "org_id" FROM "github_installations"
	ON CONFLICT ("installation_id") DO NOTHING;
