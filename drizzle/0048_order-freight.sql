ALTER TABLE "shipping_rates" ADD COLUMN "minimum_units" numeric(14, 3) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "shipping_rates" ADD COLUMN "minimum_amount" numeric(14, 2) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "shipping_rates" ADD COLUMN "fixed_amount" numeric(14, 2) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "shipping_rates" ADD COLUMN "volumetric_divisor" integer DEFAULT 6000 NOT NULL;--> statement-breakpoint
ALTER TABLE "shipping_rates" ADD COLUMN "container_type" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "shipping_rates" ADD COLUMN "max_weight_kg" numeric(12, 3) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "shipping_rates" ADD COLUMN "origin" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "shipping_rates" DROP CONSTRAINT "shipping_rates_basis_check";--> statement-breakpoint
UPDATE "shipping_rates" SET "basis" = 'per_container' WHERE "basis" = 'per_40hq';--> statement-breakpoint
UPDATE "shipping_rates" SET "container_type" = '40HQ' WHERE "mode" = 'fcl' AND "container_type" = '';--> statement-breakpoint
ALTER TABLE "shipping_rates" DROP CONSTRAINT "shipping_rates_mode_check";--> statement-breakpoint
ALTER TABLE "shipping_rates" ADD CONSTRAINT "shipping_rates_mode_check" CHECK ("mode" IN ('lcl', 'fcl', 'air'));--> statement-breakpoint
ALTER TABLE "shipping_rates" ADD CONSTRAINT "shipping_rates_basis_check" CHECK ("basis" IN ('per_cbm', 'per_kg', 'per_container', 'flat'));--> statement-breakpoint
ALTER TABLE "shipping_rates" ADD CONSTRAINT "shipping_rates_container_type_check" CHECK ("container_type" IN ('', '20GP', '40GP', '40HQ'));--> statement-breakpoint
ALTER TABLE "shipping_rates" ADD CONSTRAINT "shipping_rates_volumetric_divisor_check" CHECK ("volumetric_divisor" BETWEEN 1000 AND 10000);--> statement-breakpoint
ALTER TABLE "shipping_rates" ADD CONSTRAINT "shipping_rates_nonnegative_extras_check" CHECK ("minimum_units" >= 0 AND "minimum_amount" >= 0 AND "fixed_amount" >= 0 AND "max_weight_kg" >= 0);--> statement-breakpoint
CREATE UNIQUE INDEX "shipping_rates_company_id_uq" ON "shipping_rates" USING btree ("company_id","id");--> statement-breakpoint
CREATE TABLE "order_freight_estimates" (
	"id" serial PRIMARY KEY NOT NULL,
	"company_id" integer NOT NULL,
	"order_id" integer NOT NULL,
	"rate_id" integer,
	"order_version" integer NOT NULL,
	"display_currency" text NOT NULL,
	"quote_snapshot" text NOT NULL,
	"metrics_snapshot" text NOT NULL,
	"result_snapshot" text NOT NULL,
	"rates_snapshot" text DEFAULT '{}' NOT NULL,
	"created_by" integer,
	"created_at" text DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD HH24:MI:SS') NOT NULL
);--> statement-breakpoint
ALTER TABLE "order_freight_estimates" ADD CONSTRAINT "order_freight_estimates_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_freight_estimates" ADD CONSTRAINT "order_freight_estimates_company_order_fk" FOREIGN KEY ("company_id","order_id") REFERENCES "public"."orders"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_freight_estimates" ADD CONSTRAINT "order_freight_estimates_company_rate_fk" FOREIGN KEY ("company_id","rate_id") REFERENCES "public"."shipping_rates"("company_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_freight_estimates" ADD CONSTRAINT "order_freight_estimates_company_created_by_fk" FOREIGN KEY ("company_id","created_by") REFERENCES "public"."users"("company_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_freight_estimates_order_idx" ON "order_freight_estimates" USING btree ("company_id","order_id","id");--> statement-breakpoint
ALTER TABLE "order_freight_estimates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order_freight_estimates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "order_freight_estimates" AS PERMISSIVE FOR ALL TO PUBLIC USING (company_id = NULLIF(current_setting('app.company_id', true), '')::integer) WITH CHECK (company_id = NULLIF(current_setting('app.company_id', true), '')::integer);
