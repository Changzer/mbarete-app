import type { OrderExportData } from "./order-export";
import { summarizeShipmentLines } from "./shipment-totals";

export function orderExportFixture(overrides: Partial<OrderExportData> = {}): OrderExportData {
  const lines: OrderExportData["lines"] = [{
    name: "Paper bag",
    sku: "PB-001",
    supplierCode: "FACTORY-001",
    thumb: null,
    quantity: 100,
    cartons: 2,
    unitPrice: 2,
    amount: 200,
    currency: "USD",
    ncm: "48194000",
    cartonCbm: 0.25,
    cartonWeightKg: 12.5,
    lineCbm: 0.5,
    lineWeightKg: 25,
  }];
  const shipment = summarizeShipmentLines(lines);
  return {
    company: { name: "QA Seller", addressLines: ["1 Export Road"], phone: "+86 100", email: "seller@example.com", website: "", taxId: "TAX-1", logo: null },
    doc: { number: "QA-ORDER-1", issuedOn: "12/28/2026", validUntil: "1/27/2027", validityDays: 30, currency: "USD", kind: "invoice" },
    client: { name: "QA Client", address: "Asunción", taxId: "800-1", contactPerson: "Ana", phone: "+595 21", email: "client@example.com", whatsapp: "", wechat: "" },
    terms: { incoterms: "FOB", paymentTerms: ["100% T/T"], totalCartons: shipment.totalCartons, totalCbm: "0.500000", totalWeightKg: "25.000" },
    lines,
    shipment,
    totals: { goods: 200, commissionPct: 0, commission: 0, grandTotal: 200, equivalents: [] },
    bank: null,
    notes: "",
    footerNote: [],
    sellMissingCount: 0,
    labels: {
      title: "Proforma invoice", packingListTitle: "Packing list", number: "No.", date: "Date", validUntil: "Valid until",
      billTo: "Bill to", consignee: "Consignee", terms: "Terms", incoterms: "Incoterms", currency: "Currency",
      totalCartons: "Cartons", totalCbm: "Total CBM", totalWeight: "Total weight", item: "Description", photo: "Photo",
      sku: "SKU", ncm: "NCM", quantity: "Qty", cartons: "Cartons", cbmPerCarton: "CBM/ctn", lineCbm: "Total CBM",
      kgPerCarton: "kg/ctn", lineKg: "Total kg", unitPrice: "Unit price", amount: "Amount", goodsSubtotal: "Goods subtotal",
      commissionAmount: "Commission", grandTotal: "Grand total", equivalent: "Equivalent", bankDetails: "Bank details",
      bankAccountName: "Account name", bankName: "Bank", bankAccountNumber: "Account", bankSwift: "SWIFT", notes: "Notes",
      phone: "Phone", email: "Email", website: "Web", taxId: "Tax ID", address: "Address", attn: "Attn",
      validityNote: "Prices are valid for 30 days from the date of issue.",
      partialMeasurements: "Some lines are unmeasured; affected CBM/weight totals are partial.",
    },
    ...overrides,
  };
}
