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
ALTER TABLE "test_attachments" ADD CONSTRAINT "test_attachments_execution_id_test_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "public"."test_executions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "test_attachments_execution_id_index" ON "test_attachments" USING btree ("execution_id");--> statement-breakpoint
INSERT INTO "test_attachments" ("execution_id", "kind", "object_key", "content_type", "size_bytes", "name", "created_at")
SELECT "id", 'trace', "trace_object_key", 'application/zip', COALESCE("trace_size_bytes", 0), 'trace', COALESCE("trace_uploaded_at", now())
FROM "test_executions" WHERE "trace_object_key" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "test_executions" DROP COLUMN "trace_object_key";--> statement-breakpoint
ALTER TABLE "test_executions" DROP COLUMN "trace_size_bytes";--> statement-breakpoint
ALTER TABLE "test_executions" DROP COLUMN "trace_uploaded_at";
