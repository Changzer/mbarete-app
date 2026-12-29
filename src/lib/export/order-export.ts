import { getTranslations } from "next-intl/server";
import { formatNcm } from "@/lib/customs";
import { getOrderView } from "@/lib/queries/order-view";
import {
  getCompanyProfile,
  getBankAccounts,
  resolveProformaBank,
} from "@/lib/queries/settings";
import { formatCbm, formatWeightKg } from "@/lib/calculations";
import { parsePartiesSnapshot, usesFrozenParties } from "@/lib/parties-snapshot";
import { getImageDetailsByProduct, getProducts } from "@/lib/queries/catalog";
import { readExportThumbImage, readExportLogo, type ExportImage, type ExportLogo } from "./thumbs";
import { formatShipmentTotal, summarizeShipmentLines } from "./shipment-totals";
import { currentProductThumbPath } from "@/lib/queries/current-thumb";
import type { Locale } from "@/i18n/routing";

/**
 * Everything the XLSX and PDF order exports print, assembled once so the two
 * files and the on-screen proforma can never disagree.
 *
 * Customer documents show the SELL price only. `getOrderView` already folds
 * the fallback in (cost stands in when no sell price was set) and flags those
 * rows with `sellMissing`, so callers can warn the agent before a file that
 * quotes cost leaves the building. The real cost is never in this structure.
 */
export type OrderExportLine = {
  name: string;
  sku: string;
  /** the factory's own style/model number; "" when none recorded */
  supplierCode: string;
  /** small product photo as JPEG bytes and real dimensions; null when absent */
  thumb: ExportImage | null;
  quantity: number;
  cartons: number | null;
  unitPrice: number;
  amount: number;
  currency: string;
  /**
   * The product's NCM (HS code) in the customs format, "" when unknown.
   * Read from the live product: a classification corrected after the order
   * was saved is the one the forwarder should declare.
   */
  ncm: string;
  /** Logistics for the packing list: one carton, and the whole line. */
  cartonCbm: number;
  cartonWeightKg: number;
  lineCbm: number;
  lineWeightKg: number;
};

export type OrderExportData = {
  company: {
    name: string;
    addressLines: string[];
    phone: string;
    email: string;
    website: string;
    taxId: string;
    /** the tenant's letterhead logo, normalised for embedding; null = text-only */
    logo: ExportLogo | null;
  };
  doc: {
    number: string;
    issuedOn: string;
    validUntil: string | null;
    validityDays: number;
    currency: string;
    /**
     * A draft is a price quote — the client is still deciding — so the file
     * says "Price Quote" and carries no bill-to or terms block. Only a
     * confirmed/shipped order exports as a proforma invoice.
     */
    kind: "quote" | "invoice";
  };
  client: {
    name: string;
    address: string;
    taxId: string;
    contactPerson: string;
    phone: string;
    email: string;
    whatsapp: string;
    wechat: string;
  } | null;
  terms: {
    incoterms: string;
    paymentTerms: string[];
    totalCartons: number;
    totalCbm: string;
    totalWeightKg: string;
  };
  lines: OrderExportLine[];
  shipment: ReturnType<typeof summarizeShipmentLines>;
  totals: {
    goods: number;
    commissionPct: number;
    commission: number;
    grandTotal: number;
    equivalents: { currency: string; amount: number }[];
  };
  bank: {
    accountName: string;
    bankName: string;
    accountNumber: string;
    swift: string;
    addressLines: string[];
  } | null;
  notes: string;
  footerNote: string[];
  /** count of lines quoting cost because no sell price was set */
  sellMissingCount: number;
  labels: Record<string, string>;
};

function splitLines(text: string): string[] {
  return text.split("\n").map((l) => l.trim()).filter(Boolean);
}

export async function getOrderExportData(
  companyId: number,
  orderId: number,
  locale: Locale,
): Promise<OrderExportData | null> {
  const view = await getOrderView(companyId, orderId, locale);
  if (!view) return null;
  const { order, client, rows, targets, totals } = view;
  const [company, accounts, t, orderT] = await Promise.all([
    getCompanyProfile(companyId, order.legalEntityId),
    getBankAccounts(companyId, order.legalEntityId),
    getTranslations({ locale, namespace: "proforma" }),
    getTranslations({ locale, namespace: "orders" }),
  ]);
  // A draft is still a negotiation: the file is a price quote, not an invoice.
  const isQuote = order.status === "draft";

  // Product photos for the line items: a current cropped thumbnail when the
  // transcription pass made one, else the first current catalog photo. A
  // later catalog upload makes an older crop stale, including on old products.
  const productRows = await getProducts(companyId);
  const productMap = new Map(productRows.map((p) => [p.id, p]));
  const imagesByProduct = await getImageDetailsByProduct(rows.map((r) => r.productId));
  const thumbs = await Promise.all(
    rows.map(async (r) => {
      const product = productMap.get(r.productId);
      const images = imagesByProduct.get(r.productId) ?? [];
      return readExportThumbImage(await currentProductThumbPath(product, images));
    }),
  );

  // Confirmed and shipped documents render the parties frozen at
  // confirmation; a draft quote renders live data (see parties-snapshot.ts).
  const frozen = usesFrozenParties(order.status)
    ? parsePartiesSnapshot(order.partiesSnapshot)
    : null;
  const seller = frozen?.seller ?? {
    companyName: company.companyName,
    addressLines: company.addressLines,
    phone: company.phone,
    email: company.email,
    website: company.website,
    taxId: company.taxId,
    incoterms: company.incoterms,
    paymentTerms: company.paymentTerms,
    footerNote: company.footerNote,
    validityDays: company.validityDays,
  };
  const billTo = frozen
    ? frozen.client
    : client
      ? {
          companyName: client.companyName,
          address: client.boothLocation ?? "",
          taxId: client.taxId ?? "",
          contactPerson: client.contactPerson ?? "",
          phone: client.phone ?? "",
          email: client.email ?? "",
          whatsapp: client.whatsapp ?? "",
          wechat: client.wechat ?? "",
        }
      : null;
  const bank = frozen ? frozen.bank : resolveProformaBank(accounts, order.bankAccountId, company);
  const quote = order.displayCurrency;
  const issued = new Date(order.createdAt);
  const validUntil = new Date(issued);
  validUntil.setDate(validUntil.getDate() + seller.validityDays);
  const shipment = summarizeShipmentLines(rows);

  return {
    company: {
      name: seller.companyName || t("yourCompany"),
      addressLines: splitLines(seller.addressLines),
      phone: seller.phone,
      email: seller.email,
      website: seller.website,
      taxId: seller.taxId,
      // Live rather than frozen, like the on-screen proforma: the parties
      // freeze protects the agreed facts, not the decoration around them.
      logo: await readExportLogo(company.logoPath || null),
    },
    doc: {
      number: order.orderNumber,
      issuedOn: issued.toLocaleDateString(locale),
      validUntil:
        seller.validityDays > 0 ? validUntil.toLocaleDateString(locale) : null,
      validityDays: seller.validityDays,
      currency: quote,
      kind: isQuote ? "quote" : "invoice",
    },
    // No bill-to on a quote: nothing is owed by anyone yet.
    client: !isQuote && billTo
      ? {
          name: billTo.companyName,
          address: billTo.address,
          taxId: billTo.taxId,
          contactPerson: billTo.contactPerson,
          phone: billTo.phone,
          email: billTo.email,
          whatsapp: billTo.whatsapp,
          wechat: billTo.wechat,
        }
      : null,
    terms: {
      incoterms: seller.incoterms,
      paymentTerms: splitLines(seller.paymentTerms),
      totalCartons: shipment.totalCartons,
      totalCbm: formatShipmentTotal(shipment.totalCbm, formatCbm(shipment.totalCbm), shipment.volumePartial),
      totalWeightKg: formatShipmentTotal(shipment.totalWeightKg, formatWeightKg(shipment.totalWeightKg), shipment.weightPartial),
    },
    shipment,
    lines: rows.map((r, i) => ({
      name: r.name,
      sku: r.sku,
      supplierCode: r.supplierCode,
      thumb: thumbs[i],
      quantity: r.quantity,
      cartons: r.cartons,
      unitPrice: r.sellPrice,
      amount: r.sellTotal,
      currency: r.sellCurrency,
      ncm: formatNcm(productMap.get(r.productId)?.hsCode),
      cartonCbm: r.cartonCbm,
      cartonWeightKg: r.cartonWeightKg,
      lineCbm: r.lineCbm,
      lineWeightKg: r.lineWeightKg,
    })),
    totals: {
      goods: totals.goods[quote] ?? 0,
      commissionPct: order.commissionPct,
      commission: totals.commission[quote] ?? 0,
      grandTotal: totals.grandTotal[quote] ?? 0,
      equivalents: targets
        .filter((c) => c !== quote)
        .map((c) => ({ currency: c, amount: totals.grandTotal[c] ?? 0 })),
    },
    bank: bank
      ? {
          accountName: bank.accountName,
          bankName: bank.bankName,
          accountNumber: bank.accountNumber,
          swift: bank.swift,
          addressLines: splitLines(bank.bankAddress),
        }
      : null,
    notes: order.notes ?? "",
    footerNote: splitLines(seller.footerNote),
    sellMissingCount: rows.filter((r) => r.sellMissing).length,
    labels: {
      title: isQuote ? t("quoteTitle") : t("title"),
      packingListTitle: t("packingListTitle"),
      ncm: t("ncm"),
      consignee: t("consignee"),
      cbmPerCarton: t("cbmPerCarton"),
      kgPerCarton: t("kgPerCarton"),
      lineCbm: t("lineCbm"),
      lineKg: t("lineKg"),
      photo: t("photo"),
      number: t("number"),
      date: t("date"),
      validUntil: t("validUntil"),
      billTo: t("billTo"),
      address: t("address"),
      attn: t("attn"),
      phone: t("phone"),
      email: t("email"),
      website: t("website"),
      taxId: t("taxId"),
      terms: t("terms"),
      incoterms: t("incoterms"),
      currency: t("currency"),
      item: t("item"),
      sku: t("sku"),
      quantity: t("quantity"),
      cartons: t("cartons"),
      unitPrice: t("unitPrice"),
      amount: t("amount"),
      bankDetails: t("bankDetails"),
      bankAccountName: t("bankAccountName"),
      bankName: t("bankName"),
      bankAccountNumber: t("bankAccountNumber"),
      bankSwift: t("bankSwift"),
      equivalent: t("equivalent"),
      goodsSubtotal: orderT("goodsSubtotal"),
      commissionAmount: orderT("commissionAmount"),
      grandTotal: orderT("grandTotal"),
      notes: orderT("notes"),
      totalCartons: orderT("totalCartons"),
      totalCbm: orderT("totalCbm"),
      totalWeight: orderT("totalWeight"),
      validityNote: t("validityNote", { days: seller.validityDays }),
      partialMeasurements: t("partialMeasurements"),
    },
  };
}
