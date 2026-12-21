CREATE TABLE "bibliography_entry" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"lang" text,
	"title_en" text,
	"authors" text,
	"year" integer,
	"container" text,
	"isbn" text,
	"url" text,
	"note" text,
	"created_by_user_id" uuid,
	"removed_at" timestamp with time zone,
	"removed_by_user_id" uuid,
	"removed_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bibliography_entry_kind_check" CHECK ("kind" IN ('book', 'article', 'chapter', 'thesis', 'other')),
	CONSTRAINT "bibliography_entry_title_length" CHECK (char_length("title") BETWEEN 1 AND 300),
	CONSTRAINT "bibliography_entry_lang_format" CHECK ("lang" IS NULL OR "lang" ~ '^[a-z]{2,3}(-[A-Za-z0-9]{1,8})*$'),
	CONSTRAINT "bibliography_entry_title_en_length" CHECK ("title_en" IS NULL OR char_length("title_en") BETWEEN 1 AND 300),
	CONSTRAINT "bibliography_entry_authors_length" CHECK ("authors" IS NULL OR char_length("authors") BETWEEN 1 AND 300),
	CONSTRAINT "bibliography_entry_year_range" CHECK ("year" IS NULL OR "year" BETWEEN 1600 AND 2100),
	CONSTRAINT "bibliography_entry_container_length" CHECK ("container" IS NULL OR char_length("container") BETWEEN 1 AND 200),
	CONSTRAINT "bibliography_entry_isbn_format" CHECK ("isbn" IS NULL OR "isbn" ~ '^([0-9]{9}[0-9X]|97[89][0-9]{10})$'),
	CONSTRAINT "bibliography_entry_url_https" CHECK ("url" IS NULL OR ("url" ~ '^https://' AND char_length("url") <= 500)),
	CONSTRAINT "bibliography_entry_note_length" CHECK ("note" IS NULL OR char_length("note") BETWEEN 1 AND 1000),
	CONSTRAINT "bibliography_entry_removed" CHECK (("removed_at" IS NULL) = ("removed_reason" IS NULL)),
	CONSTRAINT "bibliography_entry_removed_reason_length" CHECK ("removed_reason" IS NULL OR char_length("removed_reason") BETWEEN 1 AND 1000)
);
--> statement-breakpoint
CREATE TABLE "bibliography_person" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"entry_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"role" text NOT NULL,
	"added_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bibliography_person_role_check" CHECK ("role" IN ('author', 'about', 'mentioned'))
);
--> statement-breakpoint
CREATE INDEX "bibliography_entry_created_by_user_id_idx" ON "bibliography_entry" ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "bibliography_entry_removed_by_user_id_idx" ON "bibliography_entry" ("removed_by_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bibliography_person_key" ON "bibliography_person" ("entry_id","person_id");--> statement-breakpoint
CREATE INDEX "bibliography_person_person_id_idx" ON "bibliography_person" ("person_id");--> statement-breakpoint
CREATE INDEX "bibliography_person_added_by_user_id_idx" ON "bibliography_person" ("added_by_user_id");--> statement-breakpoint
ALTER TABLE "bibliography_entry" ADD CONSTRAINT "bibliography_entry_created_by_user_id_auth_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "auth_user"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "bibliography_entry" ADD CONSTRAINT "bibliography_entry_removed_by_user_id_auth_user_id_fkey" FOREIGN KEY ("removed_by_user_id") REFERENCES "auth_user"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "bibliography_person" ADD CONSTRAINT "bibliography_person_entry_id_bibliography_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "bibliography_entry"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "bibliography_person" ADD CONSTRAINT "bibliography_person_person_id_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "person"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "bibliography_person" ADD CONSTRAINT "bibliography_person_added_by_user_id_auth_user_id_fkey" FOREIGN KEY ("added_by_user_id") REFERENCES "auth_user"("id") ON DELETE RESTRICT;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "bibliography_entry" TO app_rw;--> statement-breakpoint
REVOKE ALL ON TABLE "bibliography_entry" FROM app_public_ro;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "bibliography_person" TO app_rw;--> statement-breakpoint
REVOKE ALL ON TABLE "bibliography_person" FROM app_public_ro;
