import { convert, roundMoney, UnknownCurrencyError, type CurrencyRates } from "@/lib/calculations";
import { canonicalCurrencyCode, canonicalCurrencyRates } from "@/lib/currency";

export type Destination = "BR" | "PY";
export const DESTINATIONS: readonly Destination[] = ["BR", "PY"];
export const FREIGHT_MODES = ["lcl", "fcl", "air"] as const;
export type FreightMode = (typeof FREIGHT_MODES)[number];
export const FREIGHT_BASES = ["per_cbm", "per_kg", "per_container", "flat"] as const;
export type FreightBasis = (typeof FREIGHT_BASES)[number];

export type FreightQuote = {
  destination: Destination;
  mode: FreightMode;
  basis: FreightBasis;
  amount: number;
  currency: string;
  usableCbm: number;
  minimumUnits: number;
  minimumAmount: number;
  fixedAmount: number;
  volumetricDivisor: number;
  containerType: "" | "20GP" | "40GP" | "40HQ";
  maxWeightKg: number;
  origin: string;
  effectiveFrom: string;
  note: string;
  containerCount: number;
};

export type FreightMetrics = {
  totalCartons: number;
  totalCbm: number;
  totalWeightKg: number;
  missingVolume: boolean;
  missingWeight: boolean;
  estimatedCarton: boolean;
};

export type FreightResult = {
  currency: string;
  targetCurrency: string;
  amount: number | null;
  convertedAmount: number | null;
  chargeableCbm: number | null;
  volumetricWeightKg: number | null;
  chargeableWeightKg: number | null;
  capacityCbm: number | null;
  overCapacity: boolean;
  minimumApplied: boolean;
  missing: ("volume" | "weight" | "currency")[];
};

export type FreightSnapshot = {
  id: number;
  rateId: number | null;
  orderVersion: number;
  quote: FreightQuote;
  metrics: FreightMetrics;
  result: FreightResult;
  rates: CurrencyRates;
  createdAt: string;
  createdBy: number | null;
};

export function latestFreightRates<T extends { destination: string; mode: string; effectiveFrom: string; id?: number }>(
  rows: T[],
  asOf = new Date().toISOString().slice(0, 10),
): Map<string, T> {
  const latest = new Map<string, T>();
  for (const row of rows) {
    if (row.effectiveFrom > asOf) continue;
    const key = `${row.destination}:${row.mode}`;
    const current = latest.get(key);
    if (!current || row.effectiveFrom > current.effectiveFrom ||
      (row.effectiveFrom === current.effectiveFrom && (row.id ?? 0) > (current.id ?? 0))) {
      latest.set(key, row);
    }
  }
  return latest;
}

export function shipmentMetrics(lines: {
  quantity: number;
  cartons: number;
  cbm: number;
  weightKg: number;
  hasVolume: boolean;
  hasWeight: boolean;
  estimatedCarton?: boolean;
}[]): FreightMetrics {
  return lines.reduce<FreightMetrics>((total, line) => {
    if (line.quantity <= 0) return total;
    total.totalCartons += line.cartons;
    total.totalCbm += line.cbm;
    total.totalWeightKg += line.weightKg;
    total.missingVolume ||= !line.hasVolume;
    total.missingWeight ||= !line.hasWeight;
    total.estimatedCarton ||= Boolean(line.estimatedCarton);
    return total;
  }, {
    totalCartons: 0,
    totalCbm: 0,
    totalWeightKg: 0,
    missingVolume: false,
    missingWeight: false,
    estimatedCarton: false,
  });
}

export function calculateFreight(
  quote: FreightQuote,
  metrics: FreightMetrics,
  targetCurrency: string,
  exchangeRates: CurrencyRates,
): FreightResult {
  const target = canonicalCurrencyCode(targetCurrency);
  const currency = canonicalCurrencyCode(quote.currency);
  const missing: FreightResult["missing"] = [];
  const validAmount = Number.isFinite(quote.amount) && quote.amount > 0;
  const validVolume = !metrics.missingVolume && Number.isFinite(metrics.totalCbm) && metrics.totalCbm > 0;
  const validWeight = !metrics.missingWeight && Number.isFinite(metrics.totalWeightKg) && metrics.totalWeightKg > 0;
  const divisor = quote.volumetricDivisor > 0 ? quote.volumetricDivisor : 6000;
  const volumetricWeightKg = validVolume ? (metrics.totalCbm * 1_000_000) / divisor : null;
  const chargeableCbm = quote.basis === "per_cbm" && validVolume
    ? Math.max(metrics.totalCbm, Math.max(0, quote.minimumUnits))
    : null;
  const chargeableWeightKg = quote.basis === "per_kg" && validWeight && volumetricWeightKg !== null
    ? Math.max(metrics.totalWeightKg, volumetricWeightKg, Math.max(0, quote.minimumUnits))
    : null;
  const containers = Number.isInteger(quote.containerCount) && quote.containerCount > 0 ? quote.containerCount : 0;
  const capacityCbm = quote.basis === "per_container" && quote.usableCbm > 0 && containers > 0
    ? quote.usableCbm * containers
    : null;

  let base: number | null = null;
  if (validAmount) {
    if (quote.basis === "per_cbm") {
      if (chargeableCbm !== null) base = quote.amount * chargeableCbm;
      else missing.push("volume");
    } else if (quote.basis === "per_kg") {
      if (!validVolume) missing.push("volume");
      if (!validWeight) missing.push("weight");
      if (chargeableWeightKg !== null) base = quote.amount * chargeableWeightKg;
    } else if (quote.basis === "per_container" && containers > 0) {
      base = quote.amount * containers;
    } else if (quote.basis === "flat") {
      base = quote.amount;
    }
  }

  const minimumApplied = base !== null && quote.minimumAmount > base;
  const beforeFixed = base === null ? null : Math.max(base, Math.max(0, quote.minimumAmount));
  const calculated = beforeFixed === null ? null : beforeFixed + Math.max(0, quote.fixedAmount || 0);
  const amount = calculated !== null && Number.isFinite(calculated) ? roundMoney(calculated) : null;
  let convertedAmount: number | null = null;
  if (amount !== null) {
    try {
      const rates = canonicalCurrencyRates(exchangeRates);
      if (currency !== target) {
        for (const code of [currency, target]) {
          if (!Number.isFinite(rates[code]) || !(rates[code] > 0)) throw new UnknownCurrencyError(code);
        }
      }
      convertedAmount = roundMoney(convert(amount, currency, target, rates));
    } catch (error) {
      if (error instanceof UnknownCurrencyError) missing.push("currency");
      else throw error;
    }
  }

  return {
    currency,
    targetCurrency: target,
    amount,
    convertedAmount,
    chargeableCbm,
    volumetricWeightKg,
    chargeableWeightKg,
    capacityCbm,
    overCapacity: capacityCbm !== null && validVolume && metrics.totalCbm > capacityCbm,
    minimumApplied,
    missing: [...new Set(missing)],
  };
}

export function freightQuoteKey(quote: FreightQuote): string {
  return JSON.stringify(Object.entries(quote).sort(([a], [b]) => a.localeCompare(b)));
}
