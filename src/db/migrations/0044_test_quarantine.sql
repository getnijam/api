CREATE TABLE "quarantined_tests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"test_id" text NOT NULL,
	"file" text,
	"title" text,
	"reason" text,
	"quarantined_by_user_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "quarantined_tests_project_id_test_id_unique" UNIQUE("project_id","test_id")
);
--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "quarantined_failed" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "quarantined_tests" ADD CONSTRAINT "quarantined_tests_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quarantined_tests" ADD CONSTRAINT "quarantined_tests_quarantined_by_user_id_users_id_fk" FOREIGN KEY ("quarantined_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "quarantined_tests_project_id_index" ON "quarantined_tests" USING btree ("project_id");
