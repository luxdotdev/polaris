CREATE TABLE "web_spent_refresh" (
	"hash" text PRIMARY KEY NOT NULL,
	"family_id" uuid NOT NULL,
	"retry_until" timestamp with time zone NOT NULL
);
--> statement-breakpoint
DROP INDEX "web_host_user_idx";--> statement-breakpoint
ALTER TABLE "web_host" DROP CONSTRAINT "web_host_pkey";--> statement-breakpoint
ALTER TABLE "web_host" ADD CONSTRAINT "web_host_user_id_host_id_pk" PRIMARY KEY("user_id","host_id");--> statement-breakpoint
ALTER TABLE "session" ADD COLUMN "client_kind" text;--> statement-breakpoint
ALTER TABLE "session" ADD COLUMN "device_name" text;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "has_bound_host" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "web_browser" ADD COLUMN "passkey_id" text;--> statement-breakpoint
ALTER TABLE "web_challenge" ADD COLUMN "target" text;--> statement-breakpoint
ALTER TABLE "web_grant" ADD COLUMN "family_id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "web_grant" ADD COLUMN "previous_hash" text;--> statement-breakpoint
UPDATE "user" SET "has_bound_host" = true WHERE "id" IN (SELECT "user_id" FROM "web_host");--> statement-breakpoint
-- Older browser registrations carry no passkey attribution. Require a new browser key and ceremony.
UPDATE "web_browser" SET "revoked_at" = now() WHERE "revoked_at" IS NULL;--> statement-breakpoint
-- Old rotations have no family identity. A fresh sign-in starts a tracked family.
DELETE FROM "web_grant" WHERE "kind" IN ('retry', 'refresh') OR
  ("passkey_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "web_passkey" WHERE "id" = "web_grant"."passkey_id"));--> statement-breakpoint
ALTER TABLE "web_grant" ADD CONSTRAINT "web_grant_family_id_unique" UNIQUE("family_id");--> statement-breakpoint
ALTER TABLE "web_spent_refresh" ADD CONSTRAINT "web_spent_refresh_family_id_web_grant_family_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."web_grant"("family_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "web_spent_refresh_family_idx" ON "web_spent_refresh" USING btree ("family_id");--> statement-breakpoint
ALTER TABLE "web_grant" ADD CONSTRAINT "web_grant_passkey_id_web_passkey_id_fk" FOREIGN KEY ("passkey_id") REFERENCES "public"."web_passkey"("id") ON DELETE cascade ON UPDATE no action;
