ALTER TABLE "organization_settings" ADD COLUMN "public_links" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "public_token" text;--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "public_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "public_by" text;--> statement-breakpoint
CREATE UNIQUE INDEX "artifacts_public_token_index" ON "artifacts" USING btree ("public_token");