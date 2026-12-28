import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import ExcelJS from "exceljs";
import { readExportThumbImage } from "./thumbs";
import { buildOrderPdf } from "./order-pdf";
import { buildPackingListPdf } from "./packing-list-pdf";
import { buildOrderXlsx } from "./order-xlsx";
import { orderExportFixture } from "./order-export.test-fixtures";

test("export thumbnails preserve rotated dimensions in real documents and ignore broken files", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "export-thumb-"));
  const previous = process.env.UPLOADS_DIR;
  process.env.UPLOADS_DIR = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  const source = await sharp({
    create: { width: 72, height: 36, channels: 3, background: { r: 20, g: 60, b: 100 } },
  }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  await writeFile(path.join(root, "rotated.jpg"), source);
  await writeFile(path.join(root, "broken.jpg"), "not a JPEG");
  const image = await readExportThumbImage("/uploads/rotated.jpg");
  assert.ok(image);
  assert.equal(image.width, 36);
  assert.equal(image.height, 72);
  assert.ok(image.data.length > 0);
  const data = orderExportFixture();
  data.lines[0].thumb = image;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load((await buildOrderXlsx(data)) as unknown as ArrayBuffer);
  const embedded = workbook.worksheets[0].getImages()[0];
  assert.deepEqual((embedded.range as unknown as { ext: unknown }).ext, { width: 21, height: 42 });
  const metadata = await sharp(Buffer.from(workbook.getImage(Number(embedded.imageId)).buffer as ArrayBuffer)).metadata();
  assert.equal(metadata.width, 36);
  assert.equal(metadata.height, 72);
  for (const pdf of [await buildOrderPdf(data), await buildPackingListPdf(data)]) {
    assert.match(pdf.toString("latin1"), /\/Subtype \/Image/);
  }
  assert.equal(await readExportThumbImage("/uploads/broken.jpg"), null);
  assert.equal(await readExportThumbImage("/uploads/missing.jpg"), null);
});
