CREATE TABLE "video_thumbnail" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"provider" text NOT NULL,
	"video_id" text NOT NULL,
	"status" text NOT NULL,
	"storage_key" text,
	"sha256" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "video_thumbnail_provider_check" CHECK ("provider" IN ('youtube', 'vimeo')),
	CONSTRAINT "video_thumbnail_status_check" CHECK ("status" IN ('ready', 'missing', 'failed')),
	CONSTRAINT "video_thumbnail_id_format" CHECK (("provider" = 'youtube' AND "video_id" ~ '^[A-Za-z0-9_-]{11}$') OR ("provider" = 'vimeo' AND "video_id" ~ '^[0-9]{6,12}$')),
	CONSTRAINT "video_thumbnail_file" CHECK (("status" = 'ready') = ("storage_key" IS NOT NULL AND "sha256" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "video_thumbnail_video_key" ON "video_thumbnail" ("provider","video_id");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "video_thumbnail" TO app_rw;--> statement-breakpoint
REVOKE ALL ON TABLE "video_thumbnail" FROM app_public_ro;
