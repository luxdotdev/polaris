CREATE TABLE "web_recovery" (
	"challenge" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"session_id" text,
	"code_hash" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"approved_by" text
);
--> statement-breakpoint
ALTER TABLE "web_host" ADD COLUMN "bound_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL;--> statement-breakpoint
ALTER TABLE "web_passkey" ADD COLUMN "recovery" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "web_recovery" ADD CONSTRAINT "web_recovery_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "web_recovery" ADD CONSTRAINT "web_recovery_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "web_recovery_code_idx" ON "web_recovery" USING btree ("user_id","code_hash");--> statement-breakpoint
CREATE INDEX "web_recovery_expiry_idx" ON "web_recovery" USING btree ("expires_at");