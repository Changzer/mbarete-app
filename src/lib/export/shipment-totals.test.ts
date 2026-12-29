import test from "node:test";
import assert from "node:assert/strict";
import { formatShipmentTotal, summarizeShipmentLines, type ShipmentTotalLine } from "./shipment-totals";

const measured: ShipmentTotalLine = {
  quantity: 100,
  cartons: 2,
  cartonCbm: 0.25,
  cartonWeightKg: 12.5,
  lineCbm: 0.5,
  lineWeightKg: 25,
};

test("complete and wholly unmeasured shipments retain their numeric totals", () => {
  assert.deepEqual(summarizeShipmentLines([measured]), {
    totalCartons: 2,
    totalCbm: 0.5,
    totalWeightKg: 25,
    volumePartial: false,
    weightPartial: false,
    measurementsPartial: false,
  });
  assert.deepEqual(summarizeShipmentLines([
    { ...measured, cartonCbm: 0, cartonWeightKg: 0, lineCbm: 0, lineWeightKg: 0 },
  ]), {
    totalCartons: 2,
    totalCbm: 0,
    totalWeightKg: 0,
    volumePartial: false,
    weightPartial: false,
    measurementsPartial: true,
  });
});

test("a known measurement beside an unmeasured line is explicitly a lower bound", () => {
  const shipment = summarizeShipmentLines([
    measured,
    { ...measured, cartons: 1, cartonCbm: 0, cartonWeightKg: 0, lineCbm: 0, lineWeightKg: 0 },
  ]);
  assert.equal(shipment.totalCbm, 0.5);
  assert.equal(shipment.totalWeightKg, 25);
  assert.equal(shipment.totalCartons, 3);
  assert.equal(shipment.volumePartial, true);
  assert.equal(shipment.weightPartial, true);
  assert.equal(shipment.measurementsPartial, true);
  assert.equal(formatShipmentTotal(shipment.totalCbm, "0.500", shipment.volumePartial), "≥ 0.500");
  assert.equal(formatShipmentTotal(0, "0.000", false), "—");
});

test("volume and weight completeness are tracked separately and zero-quantity lines do not contribute", () => {
  const shipment = summarizeShipmentLines([
    { ...measured, cartonCbm: 0, lineCbm: 0 },
    { ...measured, quantity: 0, cartons: null, cartonCbm: 0, cartonWeightKg: 0, lineCbm: 0, lineWeightKg: 0 },
  ]);
  assert.equal(shipment.volumePartial, false);
  assert.equal(shipment.weightPartial, false);
  assert.equal(shipment.measurementsPartial, true);
  assert.equal(shipment.totalWeightKg, 25);
  assert.equal(formatShipmentTotal(shipment.totalWeightKg, "25.000", shipment.weightPartial), "25.000");
});
