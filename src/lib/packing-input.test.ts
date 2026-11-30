import test from "node:test";
import assert from "node:assert/strict";
import { packingDecimalToNumber } from "./packing-input";

test("packing decimals accept comma-decimal CBM and weight without thousand-group ambiguity", () => {
  assert.equal(packingDecimalToNumber("15,125"), 15.125);
  assert.equal(packingDecimalToNumber("0,08833"), 0.08833);
  assert.equal(packingDecimalToNumber("15.125"), 15.125);
  assert.equal(packingDecimalToNumber("1,234.5"), 1234.5);
  assert.equal(packingDecimalToNumber("1.234,5"), 1234.5);
  assert.equal(packingDecimalToNumber(""), 0);
  assert.ok(Number.isNaN(packingDecimalToNumber("not-a-number")));
});
