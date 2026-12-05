CREATE TABLE "host_link" (
	"issuer" text NOT NULL,
	"person_id" text NOT NULL,
	"host_id" text NOT NULL,
	"name" text NOT NULL,
	"host_relay_address" text NOT NULL,
	"host_noise_key" text NOT NULL,
	"relay_url" text,
	"link_relay_address" text NOT NULL,
	"link_noise_key" text NOT NULL,
	"link_secret" text NOT NULL,
	"registered_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone,
	CONSTRAINT "host_link_issuer_person_id_host_id_pk" PRIMARY KEY("issuer","person_id","host_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "host_link_name_idx" ON "host_link" USING btree ("issuer","person_id",lower("name"));