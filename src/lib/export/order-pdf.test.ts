import test from "node:test";
import assert from "node:assert/strict";
import { buildOrderPdf, orderPdfPhotoLayout } from "./order-pdf";
import { buildPackingListPdf } from "./packing-list-pdf";
import { measureTableRow, openPdf } from "./pdf-common";
import { orderExportFixture } from "./order-export.test-fixtures";
import { summarizeShipmentLines } from "./shipment-totals";

test("64px proforma photos do not overlap descriptions or SKU columns", () => {
  const layout = orderPdfPhotoLayout();
  assert.equal(layout.photoSize, 48);
  assert.equal(layout.itemWidth, 128);
  assert.ok(layout.photoX + layout.photoColumnWidth <= layout.itemX, "photo has its own space");
  assert.equal(layout.itemX + layout.itemWidth, layout.skuX, "description ends exactly before the SKU column");
});

test("row pagination measures wrapped text, supplier details and photos before drawing", async () => {
  const { doc, done } = openPdf("portrait");
  const col = { w: 128, align: "left" as const };
  const short = measureTableRow(doc, [{ text: "Bag", col }]);
  const long = measureTableRow(doc, [{ text: "Long product description ".repeat(12), col }]);
  const withPhoto = measureTableRow(doc, [{ text: "Bag", col }], { photoSize: 48 });
  const withSupplier = measureTableRow(doc, [{ text: "Bag", col }], { detail: { text: "FACTORY-001", width: 124 } });
  assert.ok(long > short * 5, "the wrapped name gets enough vertical space");
  assert.ok(withPhoto >= 56, "the photo and its padding fit in the reserved row");
  assert.ok(withSupplier > short, "the supplier code is included in the row height");
  doc.end();
  await done;
});

test("long proforma and packing-list rows do not split their cells onto continuation pages", async () => {
  const data = orderExportFixture({ client: null });
  data.lines = Array.from({ length: 28 }, (_, index) => ({
    ...data.lines[0],
    name: `${index + 1} Long product description `.repeat(12),
    sku: `SKU-${index + 1}`,
  }));
  data.shipment = summarizeShipmentLines(data.lines);
  const pages = (pdf: Buffer) => pdf.toString("latin1").match(/\/Type \/Page(?![A-Za-z])/g)?.length ?? 0;
  assert.equal(pages(await buildOrderPdf(data)), 8);
  assert.equal(pages(await buildPackingListPdf(data)), 8);
});
