import { z } from "zod";
import { normalizeDecimalInput } from "@/lib/decimal-input";
import { canonicalCurrencyCode } from "@/lib/currency";

const decimal = (value: unknown) => typeof value === "string" ? normalizeDecimalInput(value) : value;
const positive = z.preprocess(decimal, z.coerce.number().positive().max(9_999_999_999));
const nonNegative = z.preprocess(decimal, z.coerce.number().min(0).max(9_999_999_999));

export const freightQuoteSchema = z.object({
  destination: z.enum(["BR", "PY"]),
  mode: z.enum(["lcl", "fcl", "air"]).default("lcl"),
  basis: z.enum(["per_cbm", "per_kg", "per_container", "flat"]).default("per_cbm"),
  amount: positive,
  currency: z.string().trim().min(3).max(8).transform(canonicalCurrencyCode),
  usableCbm: z.preprocess(decimal, z.coerce.number().positive().max(200)).default(68),
  minimumUnits: nonNegative.default(0),
  minimumAmount: nonNegative.default(0),
  fixedAmount: nonNegative.default(0),
  volumetricDivisor: z.preprocess(decimal, z.coerce.number().int().min(1000).max(10_000)).default(6000),
  containerType: z.enum(["", "20GP", "40GP", "40HQ"]).default(""),
  maxWeightKg: nonNegative.default(0),
  origin: z.string().trim().max(200).default(""),
  effectiveFrom: z.iso.date(),
  note: z.string().trim().max(200).default(""),
  containerCount: z.preprocess(decimal, z.coerce.number().int().min(1).max(100)).default(1),
});

export const shippingRateSchema = freightQuoteSchema.omit({ containerCount: true });
