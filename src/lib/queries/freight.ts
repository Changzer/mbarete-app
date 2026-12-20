import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { orderFreightEstimates, shippingRates } from "@/db/schema";
import { latestFreightRates, type FreightQuote, type FreightSnapshot } from "@/lib/freight-estimate";
import { freightQuoteSchema } from "@/lib/shipping-rate-schema";

export type ShippingRateRow = typeof shippingRates.$inferSelect;
export type OrderFreightRow = typeof orderFreightEstimates.$inferSelect;

export function freightQuoteFromRate(row: ShippingRateRow, containerCount = 1): FreightQuote {
  return {
    destination: row.destination,
    mode: row.mode,
    basis: row.basis,
    amount: row.amount,
    currency: row.currency,
    usableCbm: row.usableCbm,
    minimumUnits: row.minimumUnits,
    minimumAmount: row.minimumAmount,
    fixedAmount: row.fixedAmount,
    volumetricDivisor: row.volumetricDivisor,
    containerType: row.containerType,
    maxWeightKg: row.maxWeightKg,
    origin: row.origin,
    effectiveFrom: row.effectiveFrom,
    note: row.note,
    containerCount,
  };
}

export function parseFreightSnapshot(row: OrderFreightRow): FreightSnapshot | null {
  try {
    const quote = freightQuoteSchema.safeParse(JSON.parse(row.quoteSnapshot));
    const metrics = JSON.parse(row.metricsSnapshot);
    const result = JSON.parse(row.resultSnapshot);
    const rates = JSON.parse(row.ratesSnapshot || "{}");
    if (!quote.success || !metrics || !result || !rates || typeof rates !== "object") return null;
    return {
      id: row.id,
      rateId: row.rateId,
      orderVersion: row.orderVersion,
      quote: quote.data,
      metrics,
      result,
      rates,
      createdAt: row.createdAt,
      createdBy: row.createdBy,
    };
  } catch {
    return null;
  }
}

export async function getOrderFreightHistory(companyId: number, orderId: number): Promise<FreightSnapshot[]> {
  const rows = await db
    .select()
    .from(orderFreightEstimates)
    .where(and(eq(orderFreightEstimates.companyId, companyId), eq(orderFreightEstimates.orderId, orderId)))
    .orderBy(desc(orderFreightEstimates.id));
  return rows.flatMap((row) => {
    const snapshot = parseFreightSnapshot(row);
    return snapshot ? [snapshot] : [];
  });
}

export async function getLatestCompanyFreightQuotes(companyId: number): Promise<FreightQuote[]> {
  const rows = await db.select().from(shippingRates).where(eq(shippingRates.companyId, companyId));
  return [...latestFreightRates(rows).values()].map((row) => freightQuoteFromRate(row));
}
