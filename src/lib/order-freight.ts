import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { orderFreightEstimates, shippingRates } from "@/db/schema";
import {
  calculateFreight,
  freightQuoteKey,
  shipmentMetrics,
  type FreightQuote,
} from "@/lib/freight-estimate";
import { parseFreightSnapshot } from "@/lib/queries/freight";
import type { CurrencyRates } from "@/lib/calculations";

export type FreightTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type FreightOrderLine = {
  quantity: number;
  lineCbm: number;
  lineWeightKg: number;
  cartonsSnapshot: number;
  qtyPerBoxSnapshot: number;
  cartonCbmSnapshot: number;
  cartonWeightSnapshot: number;
};

export function metricsFromOrderLines(lines: FreightOrderLine[]) {
  return shipmentMetrics(lines.map((line) => ({
    quantity: line.quantity,
    cartons: line.cartonsSnapshot > 0
      ? line.cartonsSnapshot
      : line.qtyPerBoxSnapshot > 0 ? Math.ceil(line.quantity / line.qtyPerBoxSnapshot) : 0,
    cbm: line.lineCbm,
    weightKg: line.lineWeightKg,
    hasVolume: line.lineCbm > 0 && (line.qtyPerBoxSnapshot <= 0 || line.cartonCbmSnapshot > 0),
    hasWeight: line.lineWeightKg > 0 && (line.qtyPerBoxSnapshot <= 0 || line.cartonWeightSnapshot > 0),
  })));
}

function rateKey(quote: FreightQuote) {
  return freightQuoteKey({ ...quote, containerCount: 1 });
}

async function latestSnapshot(tx: FreightTransaction, companyId: number, orderId: number) {
  const row = await tx
    .select()
    .from(orderFreightEstimates)
    .where(and(eq(orderFreightEstimates.companyId, companyId), eq(orderFreightEstimates.orderId, orderId)))
    .orderBy(desc(orderFreightEstimates.id))
    .limit(1)
    .then((rows) => rows[0]);
  return row ? parseFreightSnapshot(row) : null;
}

export async function recordFreightRevision(
  tx: FreightTransaction,
  input: {
    companyId: number;
    orderId: number;
    userId: number;
    orderVersion: number;
    displayCurrency: string;
    quote: FreightQuote;
    lines: FreightOrderLine[];
    rates: CurrencyRates;
  },
) {
  const previous = await latestSnapshot(tx, input.companyId, input.orderId);
  const changedRate = !previous || rateKey(previous.quote) !== rateKey(input.quote) || !previous.rateId;
  let rateId = previous?.rateId ?? null;
  if (changedRate) {
    const [rate] = await tx.insert(shippingRates).values({
      companyId: input.companyId,
      destination: input.quote.destination,
      mode: input.quote.mode,
      basis: input.quote.basis,
      amount: input.quote.amount,
      currency: input.quote.currency,
      usableCbm: input.quote.usableCbm,
      minimumUnits: input.quote.minimumUnits,
      minimumAmount: input.quote.minimumAmount,
      fixedAmount: input.quote.fixedAmount,
      volumetricDivisor: input.quote.volumetricDivisor,
      containerType: input.quote.containerType,
      maxWeightKg: input.quote.maxWeightKg,
      origin: input.quote.origin,
      effectiveFrom: input.quote.effectiveFrom,
      note: input.quote.note,
      createdBy: input.userId,
    }).returning({ id: shippingRates.id });
    rateId = rate.id;
  }

  const metrics = metricsFromOrderLines(input.lines);
  const rates = previous && !changedRate ? previous.rates : input.rates;
  const result = calculateFreight(input.quote, metrics, input.displayCurrency, rates);
  if (previous && freightQuoteKey(previous.quote) === freightQuoteKey(input.quote) &&
    JSON.stringify(previous.metrics) === JSON.stringify(metrics) &&
    JSON.stringify(previous.result) === JSON.stringify(result)) {
    return false;
  }

  await tx.insert(orderFreightEstimates).values({
    companyId: input.companyId,
    orderId: input.orderId,
    rateId,
    orderVersion: input.orderVersion,
    displayCurrency: input.displayCurrency,
    quoteSnapshot: JSON.stringify(input.quote),
    metricsSnapshot: JSON.stringify(metrics),
    resultSnapshot: JSON.stringify(result),
    ratesSnapshot: JSON.stringify(rates),
    createdBy: input.userId,
  });
  return true;
}

export async function recalculateStoredFreight(
  tx: FreightTransaction,
  input: {
    companyId: number;
    orderId: number;
    userId: number;
    orderVersion: number;
    displayCurrency: string;
    lines: FreightOrderLine[];
  },
) {
  const previous = await latestSnapshot(tx, input.companyId, input.orderId);
  if (!previous) return false;
  return recordFreightRevision(tx, { ...input, quote: previous.quote, rates: previous.rates });
}
