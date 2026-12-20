import test from "node:test";
import assert from "node:assert/strict";
import { calculateFreight, latestFreightRates, shipmentMetrics, type FreightQuote } from "./freight-estimate";

const quote: FreightQuote = {
  destination: "BR",
  mode: "lcl",
  basis: "per_cbm",
  amount: 120,
  currency: "USD",
  usableCbm: 68,
  minimumUnits: 0,
  minimumAmount: 0,
  fixedAmount: 0,
  volumetricDivisor: 6000,
  containerType: "",
  maxWeightKg: 0,
  origin: "Ningbo → Santos",
  effectiveFrom: "2026-12-20",
  note: "",
  containerCount: 1,
};
const metrics = { totalCartons: 20, totalCbm: 2.4, totalWeightKg: 480, missingVolume: false, missingWeight: false, estimatedCarton: false };

test("LCL prices the whole order volume, including minimum units and charges", () => {
  assert.equal(calculateFreight(quote, metrics, "USD", { USD: 1 }).amount, 288);
  assert.equal(calculateFreight({ ...quote, minimumUnits: 3 }, metrics, "USD", { USD: 1 }).amount, 360);
  const result = calculateFreight({ ...quote, minimumUnits: 3, minimumAmount: 400, fixedAmount: 25 }, metrics, "USD", { USD: 1 });
  assert.equal(result.amount, 425);
  assert.equal(result.minimumApplied, true);
  assert.equal(result.chargeableCbm, 3);
});

test("air uses the greater of gross and dimensional weight", () => {
  const result = calculateFreight(
    { ...quote, mode: "air", basis: "per_kg", amount: 5.5 },
    { ...metrics, totalCbm: 0.75, totalWeightKg: 80 },
    "USD",
    { USD: 1 },
  );
  assert.equal(result.volumetricWeightKg, 125);
  assert.equal(result.chargeableWeightKg, 125);
  assert.equal(result.amount, 687.5);
});

test("FCL charges whole containers rather than spreading an assumed full load", () => {
  const fcl = { ...quote, mode: "fcl" as const, basis: "per_container" as const, amount: 3400, containerCount: 2, containerType: "40HQ" as const };
  const result = calculateFreight(fcl, { ...metrics, totalCbm: 140 }, "USD", { USD: 1 });
  assert.equal(result.amount, 6800);
  assert.equal(result.capacityCbm, 136);
  assert.equal(result.overCapacity, true);
  assert.equal(calculateFreight(fcl, { ...metrics, totalCbm: 20 }, "USD", { USD: 1 }).amount, 6800);
});

test("a flat quote is a fixed order total", () => {
  const result = calculateFreight({ ...quote, basis: "flat", amount: 1500, fixedAmount: 75 }, metrics, "USD", { USD: 1 });
  assert.equal(result.amount, 1575);
});

test("missing measurements never become free freight", () => {
  const incomplete = { ...metrics, missingVolume: true, totalCbm: 0 };
  const sea = calculateFreight(quote, incomplete, "USD", { USD: 1 });
  assert.equal(sea.amount, null);
  assert.deepEqual(sea.missing, ["volume"]);
  const air = calculateFreight({ ...quote, mode: "air", basis: "per_kg" }, { ...incomplete, missingWeight: true }, "USD", { USD: 1 });
  assert.equal(air.amount, null);
  assert.deepEqual(air.missing, ["volume", "weight"]);
});

test("the original freight stays visible when currency conversion is unavailable", () => {
  const result = calculateFreight(quote, metrics, "BRL", { USD: 1 });
  assert.equal(result.amount, 288);
  assert.equal(result.convertedAmount, null);
  assert.deepEqual(result.missing, ["currency"]);
  assert.equal(calculateFreight(quote, metrics, "USD", {}).convertedAmount, 288);
});

test("metrics sum every order line and retain their uncertainty", () => {
  assert.deepEqual(shipmentMetrics([
    { quantity: 100, cartons: 2, cbm: 0.2, weightKg: 40, hasVolume: true, hasWeight: true },
    { quantity: 50, cartons: 1, cbm: 0, weightKg: 10, hasVolume: false, hasWeight: true, estimatedCarton: true },
  ]), { totalCartons: 3, totalCbm: 0.2, totalWeightKg: 50, missingVolume: true, missingWeight: false, estimatedCarton: true });
});


test("reusable quotes respect effective dates and same-day insertion order", () => {
  const rows = [
    { id: 1, destination: "BR", mode: "lcl", effectiveFrom: "2026-12-01" },
    { id: 2, destination: "BR", mode: "lcl", effectiveFrom: "2026-12-20" },
    { id: 3, destination: "BR", mode: "lcl", effectiveFrom: "2026-12-20" },
    { id: 4, destination: "BR", mode: "lcl", effectiveFrom: "2099-01-01" },
    { id: 5, destination: "BR", mode: "air", effectiveFrom: "2026-12-19" },
  ];
  const current = latestFreightRates(rows, "2026-12-20");
  assert.equal(current.get("BR:lcl")?.id, 3);
  assert.equal(current.get("BR:air")?.id, 5);
  assert.equal(current.size, 2);
});
