CREATE TABLE "org_usage_periods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"period_start" timestamp NOT NULL,
	"period_end" timestamp NOT NULL,
	"test_results" integer DEFAULT 0 NOT NULL,
	"synced_to_polar" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "org_usage_periods_org_id_period_start_unique" UNIQUE("org_id","period_start")
);
--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "plan" text DEFAULT 'free' NOT NULL;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "polar_customer_id" text;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "polar_subscription_id" text;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "billing_status" text;--> statement-breakpoint
ALTER TABLE "org_usage_periods" ADD CONSTRAINT "org_usage_periods_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "org_usage_periods_org_id_period_start_index" ON "org_usage_periods" USING btree ("org_id","period_start");
