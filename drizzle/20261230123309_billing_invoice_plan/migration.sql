ALTER TABLE "billing_invoice" ADD COLUMN "plan_code" text;--> statement-breakpoint
-- ADR 0111: until now a subscription never left its plan, so each payment was for the plan it has.
UPDATE "billing_invoice" SET "plan_code" = "billing_subscription"."plan_code" FROM "billing_subscription" WHERE "billing_subscription"."id" = "billing_invoice"."subscription_id";--> statement-breakpoint
ALTER TABLE "billing_invoice" ALTER COLUMN "plan_code" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_invoice" ADD CONSTRAINT "billing_invoice_plan_check" CHECK ("plan_code" IN ('free_student', 'premium_student', 'free_sifu', 'pro_sifu', 'federation'));