CREATE TABLE "org_byoc_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"db_enabled" boolean DEFAULT false NOT NULL,
	"db_dsn_encrypted" text,
	"db_schema_version" text,
	"db_status" text,
	"db_last_checked_at" timestamp,
	"db_last_error" text,
	"storage_enabled" boolean DEFAULT false NOT NULL,
	"storage_provider" text,
	"storage_bucket" text,
	"storage_region" text,
	"storage_endpoint" text,
	"storage_prefix" text,
	"storage_credentials_encrypted" text,
	"storage_status" text,
	"storage_last_error" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "org_byoc_configs_org_id_unique" UNIQUE("org_id")
);
--> statement-breakpoint
ALTER TABLE "org_byoc_configs" ADD CONSTRAINT "org_byoc_configs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;
