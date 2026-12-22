CREATE TABLE "legal_entities" (
	"id" serial PRIMARY KEY NOT NULL,
	"company_id" integer NOT NULL,
	"name" text NOT NULL,
	"short_code" text NOT NULL,
	"color" text DEFAULT 'blue' NOT NULL,
	"document_prefix" text DEFAULT '' NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"company_name" text DEFAULT '' NOT NULL,
	"address_lines" text DEFAULT '' NOT NULL,
	"phone" text DEFAULT '' NOT NULL,
	"email" text DEFAULT '' NOT NULL,
	"website" text DEFAULT '' NOT NULL,
	"tax_id" text DEFAULT '' NOT NULL,
	"logo_path" text DEFAULT '' NOT NULL,
	"payment_terms" text DEFAULT '' NOT NULL,
	"incoterms" text DEFAULT '' NOT NULL,
	"validity_days" integer DEFAULT 30 NOT NULL,
	"footer_note" text DEFAULT '' NOT NULL,
	"functional_currency" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" text DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD HH24:MI:SS') NOT NULL,
	"updated_at" text DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD HH24:MI:SS') NOT NULL,
	CONSTRAINT "legal_entities_color_check" CHECK ("color" IN ('red', 'blue', 'green', 'amber', 'purple'))
);--> statement-breakpoint
ALTER TABLE "legal_entities" ADD CONSTRAINT "legal_entities_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "legal_entities_company_id_uq" ON "legal_entities" USING btree ("company_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "legal_entities_company_code_uq" ON "legal_entities" USING btree ("company_id","short_code");--> statement-breakpoint
CREATE UNIQUE INDEX "legal_entities_primary_uq" ON "legal_entities" USING btree ("company_id") WHERE "is_primary" = true;--> statement-breakpoint
CREATE INDEX "legal_entities_company_idx" ON "legal_entities" USING btree ("company_id");--> statement-breakpoint
ALTER TABLE "legal_entities" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "legal_entities" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "legal_entities" AS PERMISSIVE FOR ALL TO PUBLIC USING (company_id = NULLIF(current_setting('app.company_id', true), '')::integer) WITH CHECK (company_id = NULLIF(current_setting('app.company_id', true), '')::integer);--> statement-breakpoint
INSERT INTO "legal_entities" (company_id,name,short_code,color,is_primary,company_name,address_lines,phone,email,website,tax_id,logo_path,payment_terms,incoterms,validity_days,footer_note,functional_currency)
SELECT c.id,COALESCE(NULLIF(cp.company_name,''),c.name),'C' || c.id,'red',true,COALESCE(cp.company_name,''),COALESCE(cp.address_lines,''),COALESCE(cp.phone,''),COALESCE(cp.email,''),COALESCE(cp.website,''),COALESCE(cp.tax_id,''),COALESCE(cp.logo_path,''),COALESCE(cp.payment_terms,''),COALESCE(cp.incoterms,''),COALESCE(cp.validity_days,30),COALESCE(cp.footer_note,''),COALESCE(cp.functional_currency,'') FROM companies c LEFT JOIN company_profile cp ON cp.company_id=c.id;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "legal_entity_id" integer;--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD COLUMN "legal_entity_id" integer;--> statement-breakpoint
ALTER TABLE "order_payments" ADD COLUMN "legal_entity_id" integer;--> statement-breakpoint
ALTER TABLE "order_expenses" ADD COLUMN "legal_entity_id" integer;--> statement-breakpoint
UPDATE "orders" o SET "legal_entity_id" = le.id FROM "legal_entities" le WHERE le.company_id=o.company_id AND le.is_primary=true;--> statement-breakpoint
UPDATE "bank_accounts" b SET "legal_entity_id" = le.id FROM "legal_entities" le WHERE le.company_id=b.company_id AND le.is_primary=true;--> statement-breakpoint
UPDATE "order_payments" p SET "legal_entity_id" = o.legal_entity_id FROM "orders" o WHERE o.company_id=p.company_id AND o.id=p.order_id;--> statement-breakpoint
UPDATE "order_expenses" e SET "legal_entity_id" = o.legal_entity_id FROM "orders" o WHERE o.company_id=e.company_id AND o.id=e.order_id;--> statement-breakpoint
CREATE UNIQUE INDEX "orders_company_legal_id_uq" ON "orders" USING btree ("company_id","legal_entity_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_accounts_company_legal_id_uq" ON "bank_accounts" USING btree ("company_id","legal_entity_id","id");--> statement-breakpoint
CREATE INDEX "orders_legal_idx" ON "orders" USING btree ("company_id","legal_entity_id");--> statement-breakpoint
CREATE INDEX "order_payments_legal_idx" ON "order_payments" USING btree ("company_id","legal_entity_id");--> statement-breakpoint
CREATE INDEX "order_expenses_legal_idx" ON "order_expenses" USING btree ("company_id","legal_entity_id");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_company_legal_entity_fk" FOREIGN KEY ("company_id","legal_entity_id") REFERENCES "public"."legal_entities"("company_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD CONSTRAINT "bank_accounts_company_legal_entity_fk" FOREIGN KEY ("company_id","legal_entity_id") REFERENCES "public"."legal_entities"("company_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" DROP CONSTRAINT "orders_company_bank_fk";--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_company_bank_fk" FOREIGN KEY ("company_id","legal_entity_id","bank_account_id") REFERENCES "public"."bank_accounts"("company_id","legal_entity_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_payments" DROP CONSTRAINT "order_payments_company_order_fk";--> statement-breakpoint
ALTER TABLE "order_payments" ADD CONSTRAINT "order_payments_company_order_fk" FOREIGN KEY ("company_id","legal_entity_id","order_id") REFERENCES "public"."orders"("company_id","legal_entity_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_payments" DROP CONSTRAINT "order_payments_company_cash_account_fk";--> statement-breakpoint
ALTER TABLE "order_payments" ADD CONSTRAINT "order_payments_company_cash_account_fk" FOREIGN KEY ("company_id","legal_entity_id","cash_account_id") REFERENCES "public"."bank_accounts"("company_id","legal_entity_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_payments" DROP CONSTRAINT "order_payments_company_settlement_account_fk";--> statement-breakpoint
ALTER TABLE "order_payments" ADD CONSTRAINT "order_payments_company_settlement_account_fk" FOREIGN KEY ("company_id","legal_entity_id","settlement_account_id") REFERENCES "public"."bank_accounts"("company_id","legal_entity_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_expenses" DROP CONSTRAINT "order_expenses_company_order_fk";--> statement-breakpoint
ALTER TABLE "order_expenses" ADD CONSTRAINT "order_expenses_company_order_fk" FOREIGN KEY ("company_id","legal_entity_id","order_id") REFERENCES "public"."orders"("company_id","legal_entity_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_expenses" DROP CONSTRAINT "order_expenses_company_account_fk";--> statement-breakpoint
ALTER TABLE "order_expenses" ADD CONSTRAINT "order_expenses_company_account_fk" FOREIGN KEY ("company_id","legal_entity_id","account_id") REFERENCES "public"."bank_accounts"("company_id","legal_entity_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
DROP INDEX "bank_accounts_tracked_currency_uq";--> statement-breakpoint
CREATE UNIQUE INDEX "bank_accounts_tracked_currency_uq" ON "bank_accounts" USING btree ("company_id","legal_entity_id",upper(trim("currency"))) WHERE "track_balance" = true;
