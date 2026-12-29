CREATE TABLE "daily_pick" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"day" date NOT NULL,
	"slot" text NOT NULL,
	"person_id" uuid,
	"lineage_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "daily_pick_slot_check" CHECK ("slot" IN ('lineage', 'sifu', 'student')),
	CONSTRAINT "daily_pick_subject" CHECK (("slot" = 'lineage') = ("lineage_id" IS NOT NULL) AND ("slot" = 'lineage') = ("person_id" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "home_picks" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "daily_pick_day_slot_key" ON "daily_pick" ("day","slot");--> statement-breakpoint
CREATE INDEX "daily_pick_person_id_idx" ON "daily_pick" ("person_id");--> statement-breakpoint
CREATE INDEX "daily_pick_lineage_id_idx" ON "daily_pick" ("lineage_id");--> statement-breakpoint
ALTER TABLE "daily_pick" ADD CONSTRAINT "daily_pick_person_id_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "person"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "daily_pick" ADD CONSTRAINT "daily_pick_lineage_id_lineage_id_fkey" FOREIGN KEY ("lineage_id") REFERENCES "lineage"("id") ON DELETE CASCADE;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "daily_pick" TO app_rw;--> statement-breakpoint
REVOKE ALL ON TABLE "daily_pick" FROM app_public_ro;
