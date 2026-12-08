ALTER TABLE "orders" ADD COLUMN "customs_regime" text DEFAULT '0110' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customs_regime_check" CHECK ("customs_regime" IN ('undecided', '0110', '1039'));--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "customs_regime" SET DEFAULT 'undecided';--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "market_transaction_no" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "market_agency_export" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_market_regime_tax_check" CHECK ("customs_regime" <> '1039' OR "tax_regime" <> 'rebate');--> statement-breakpoint
ALTER TABLE "order_documents" DROP CONSTRAINT "order_documents_kind_check";--> statement-breakpoint
ALTER TABLE "order_documents" ADD CONSTRAINT "order_documents_kind_check" CHECK ("kind" IN ('supplier_invoice', 'packing_list', 'bill_of_lading', 'inspection', 'other', 'customs_declaration', 'customs_agency_agreement', 'release_notice', 'export_invoice', 'proforma', 'export_contract', 'purchase_contract', 'domestic_freight_invoice', 'intl_freight_invoice', 'freight_breakdown', 'fx_settlement_slip', 'freight_payment_slip', 'factory_payment_slip', 'warehouse_slip', 'trade_correspondence', 'loading_video', 'market_transaction_list', 'market_product_recognition', 'market_operator_filing', 'market_exemption_filing', 'market_agency_export_agreement', 'market_agent_export_certificate'));
