import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { orderExportFixture } from "./order-export.test-fixtures";
import { buildOrderXlsx, fitExportImage } from "./order-xlsx";
import { summarizeShipmentLines } from "./shipment-totals";

async function load(data = orderExportFixture()) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await buildOrderXlsx(data)) as unknown as ArrayBuffer);
  return wb;
}

function totalRow(ws: ExcelJS.Worksheet) {
  const row = ws.getRows(1, ws.rowCount)?.find((candidate) => candidate.getCell(2).value === "Cartons");
  assert.ok(row, "shipment total row exists");
  return row;
}

function sheetText(ws: ExcelJS.Worksheet) {
  const text: string[] = [];
  ws.eachRow((row) => row.eachCell((cell) => text.push(String(cell.value ?? ""))));
  return text.join(" | ");
}

test("Excel thumbnails retain the real photo aspect ratio inside a 42px box", async () => {
  const wide = orderExportFixture();
  wide.lines[0].thumb = { data: Buffer.from("wide"), width: 80, height: 40 };
  const tall = orderExportFixture();
  tall.lines[0].thumb = { data: Buffer.from("tall"), width: 40, height: 80 };
  for (const [data, expected] of [[wide, { width: 42, height: 21 }], [tall, { width: 21, height: 42 }]] as const) {
    const ws = (await load(data)).worksheets[0];
    const images = ws.getImages();
    assert.equal(images.length, 1);
    const range = images[0].range as unknown as { ext: { width: number; height: number } };
    assert.deepEqual(range.ext, expected);
  }
  assert.deepEqual(fitExportImage({ width: 10, height: 20 }), { width: 21, height: 42 });
});

test("measured workbook totals remain ordinary numeric cells", async () => {
  const ws = (await load()).worksheets[0];
  const totals = totalRow(ws);
  assert.equal(totals.getCell(6).value, 2);
  assert.equal(totals.getCell(8).value, 0.5);
  assert.equal(totals.getCell(8).numFmt, "0.000");
  assert.equal(totals.getCell(10).value, 25);
  assert.equal(totals.getCell(10).numFmt, "0.000");
  assert.ok(!sheetText(ws).includes("unmeasured"));
});

test("a partly measured workbook keeps numeric lower-bound totals and a visible warning", async () => {
  const data = orderExportFixture();
  data.lines.push({
    ...data.lines[0],
    sku: "UNMEASURED",
    cartons: 1,
    cartonCbm: 0,
    cartonWeightKg: 0,
    lineCbm: 0,
    lineWeightKg: 0,
  });
  data.shipment = summarizeShipmentLines(data.lines);
  const ws = (await load(data)).worksheets[0];
  const totals = totalRow(ws);
  assert.equal(totals.getCell(8).value, 0.5);
  assert.equal(totals.getCell(8).numFmt, '"≥ "0.000');
  assert.equal(totals.getCell(10).value, 25);
  assert.equal(totals.getCell(10).numFmt, '"≥ "0.000');
  assert.ok(sheetText(ws).includes(data.labels.partialMeasurements));
});

test("an entirely unmeasured workbook prints dashes rather than false zeroes", async () => {
  const data = orderExportFixture();
  data.lines[0] = { ...data.lines[0], cartonCbm: 0, cartonWeightKg: 0, lineCbm: 0, lineWeightKg: 0 };
  data.shipment = summarizeShipmentLines(data.lines);
  const ws = (await load(data)).worksheets[0];
  const totals = totalRow(ws);
  assert.equal(totals.getCell(8).value, "—");
  assert.equal(totals.getCell(10).value, "—");
  assert.ok(sheetText(ws).includes(data.labels.partialMeasurements));
});
