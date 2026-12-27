ALTER TABLE "person_photo" ADD COLUMN "crop_x" double precision;--> statement-breakpoint
ALTER TABLE "person_photo" ADD COLUMN "crop_y" double precision;--> statement-breakpoint
ALTER TABLE "person_photo" ADD COLUMN "crop_size" double precision;--> statement-breakpoint
ALTER TABLE "person_photo" ADD CONSTRAINT "person_photo_crop" CHECK (("crop_x" IS NULL AND "crop_y" IS NULL AND "crop_size" IS NULL) OR ("crop_x" IS NOT NULL AND "crop_y" IS NOT NULL AND "crop_size" IS NOT NULL AND "crop_x" BETWEEN 0 AND 1 AND "crop_y" BETWEEN 0 AND 1 AND "crop_size" > 0 AND "crop_size" <= 1));