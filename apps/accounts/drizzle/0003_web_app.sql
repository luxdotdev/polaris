CREATE TABLE "web_browser" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"session_id" text NOT NULL,
	"noise_key" text NOT NULL,
	"relay_address" text NOT NULL,
	"device_name" text NOT NULL,
	"auth_time" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_statement_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "web_challenge" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"purpose" text NOT NULL,
	"challenge" text NOT NULL,
	"passkey_id" text,
	"expires_at" timestamp with time zone NOT NULL,
	"continuation" text
);
--> statement-breakpoint
CREATE TABLE "web_grant" (
	"hash" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"session_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"redirect_uri" text NOT NULL,
	"state" text NOT NULL,
	"challenge" text NOT NULL,
	"scope" text NOT NULL,
	"replay" text,
	"nonce" text,
	"passkey_id" text,
	"auth_time" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "web_host" (
	"host_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"relay_url" text NOT NULL,
	"relay_address" text NOT NULL,
	"noise_key" text NOT NULL,
	"protocol_version" integer NOT NULL,
	"daemon_version" text NOT NULL,
	"registered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone,
	"capability_hash" text NOT NULL,
	CONSTRAINT "web_host_capability_hash_unique" UNIQUE("capability_hash")
);
--> statement-breakpoint
CREATE TABLE "web_passkey" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"credential_id" text NOT NULL,
	"public_key" text NOT NULL,
	"last_used_at" timestamp with time zone,
	"counter" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "web_passkey_credential_id_unique" UNIQUE("credential_id")
);
--> statement-breakpoint
ALTER TABLE "web_browser" ADD CONSTRAINT "web_browser_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "web_browser" ADD CONSTRAINT "web_browser_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "web_challenge" ADD CONSTRAINT "web_challenge_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "web_grant" ADD CONSTRAINT "web_grant_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "web_host" ADD CONSTRAINT "web_host_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "web_passkey" ADD CONSTRAINT "web_passkey_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "web_browser_key_idx" ON "web_browser" USING btree ("user_id","noise_key");--> statement-breakpoint
CREATE INDEX "web_browser_session_idx" ON "web_browser" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "web_challenge_session_idx" ON "web_challenge" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "web_challenge_expiry_idx" ON "web_challenge" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "web_grant_session_idx" ON "web_grant" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "web_grant_expiry_idx" ON "web_grant" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "web_host_user_idx" ON "web_host" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "web_passkey_user_idx" ON "web_passkey" USING btree ("user_id");