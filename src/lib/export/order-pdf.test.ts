import test from "node:test";
import assert from "node:assert/strict";
import { orderPdfPhotoLayout } from "./order-pdf";

test("64px proforma photos do not overlap descriptions or SKU columns", () => {
  const layout = orderPdfPhotoLayout();
  assert.equal(layout.photoSize, 48);
  assert.equal(layout.itemWidth, 128);
  assert.ok(layout.photoX + layout.photoColumnWidth <= layout.itemX, "photo has its own space");
  assert.equal(layout.itemX + layout.itemWidth, layout.skuX, "description ends exactly before the SKU column");
});
