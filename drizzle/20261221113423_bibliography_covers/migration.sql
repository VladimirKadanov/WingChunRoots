ALTER TABLE "bibliography_entry" ADD COLUMN "cover_storage_key" text;--> statement-breakpoint
ALTER TABLE "bibliography_entry" ADD COLUMN "cover_sha256" text;--> statement-breakpoint
ALTER TABLE "bibliography_entry" ADD COLUMN "cover_side" integer;--> statement-breakpoint
ALTER TABLE "bibliography_entry" ADD CONSTRAINT "bibliography_entry_cover" CHECK (("cover_storage_key" IS NULL) = ("cover_sha256" IS NULL) AND ("cover_sha256" IS NULL) = ("cover_side" IS NULL));