import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile, rm, utimes } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import ExcelJS from "exceljs";
import sharp from "sharp";
import pg from "pg";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const EMAIL = process.env.UI_TEST_EMAIL ?? "admin@example.com";
const PASSWORD = process.env.UI_TEST_PASSWORD ?? "change-me";
const UPLOADS = process.env.UPLOADS_DIR ?? "uploads";

test("a proforma uses the current catalog photo after it replaces an old cropped thumbnail", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch();
  const sql = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await sql.connect();
  let orderId, productId, clientId;
  const paths = new Set();
  try {
    const account = (await sql.query("SELECT id,company_id FROM users WHERE email=$1", [EMAIL])).rows[0];
    const company = account.company_id;
    const oldImage = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 220, g: 0, b: 0 } } }).jpeg().toBuffer();
    const replacement = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 0, g: 220, b: 0 } } }).jpeg().toBuffer();
    await mkdir(path.join(UPLOADS, `c${company}`), { recursive: true });
    const oldThumb = `/uploads/c${company}/thumb-old.jpg`;
    const oldPhoto = `/uploads/c${company}/old-photo.jpg`;
    paths.add(oldThumb);
    paths.add(oldPhoto);
    await writeFile(path.join(UPLOADS, `c${company}`, "thumb-old.jpg"), oldImage);
    await writeFile(path.join(UPLOADS, `c${company}`, "old-photo.jpg"), oldImage);

    const category = (await sql.query("SELECT id FROM categories WHERE company_id=$1 ORDER BY id LIMIT 1", [company])).rows[0].id;
    productId = (await sql.query(
      "INSERT INTO products(company_id,category_id,sku,name_en,name_zh,thumb_path,price,currency,sell_price,sell_currency) VALUES ($1,$2,'THUMB-QA','Thumbnail QA','', $3,10,'USD',10,'USD') RETURNING id",
      [company, category, oldThumb],
    )).rows[0].id;
    await sql.query("INSERT INTO product_images(company_id,product_id,path,sort_order) VALUES ($1,$2,$3,0)", [company, productId, oldPhoto]);
    clientId = (await sql.query("INSERT INTO contacts(company_id,type,company_name) VALUES ($1,'client','Thumbnail QA Client') RETURNING id", [company])).rows[0].id;
    orderId = (await sql.query(
      "INSERT INTO orders(company_id,order_number,client_id,status,display_currency,secondary_currency,rates_snapshot,created_by) VALUES ($1,'THUMB-QA',$2,'confirmed','USD','CNY','{\"USD\":1,\"CNY\":0.14}',$3) RETURNING id",
      [company, clientId, account.id],
    )).rows[0].id;
    await sql.query(
      `INSERT INTO order_items(company_id,order_id,product_id,quantity,unit_price_snapshot,sell_price_snapshot,currency_snapshot,sell_currency_snapshot,moq_snapshot,line_total,line_cbm,line_weight_kg)
       VALUES ($1,$2,$3,10,10,10,'USD','USD',1,100,1,1)`,
      [company, orderId, productId],
    );

    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${BASE}/en/login`);
    await page.fill('input[name="email"]', EMAIL);
    await page.fill('input[name="password"]', PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL(/catalog/, { timeout: 30_000 });

    await page.goto(`${BASE}/en/catalog/${productId}/edit`);
    await page.getByTestId("save-product").click();
    await page.waitForURL(/\/en\/catalog(?:\?|$)/, { timeout: 30_000 });
    assert.equal((await sql.query("SELECT thumb_path FROM products WHERE id=$1", [productId])).rows[0].thumb_path, oldThumb, "unchanged photos keep their valid crop");

    await page.goto(`${BASE}/en/catalog/${productId}/edit`);
    await page.locator('input[accept="image/*"][multiple]').setInputFiles({ name: "replacement.jpg", mimeType: "image/jpeg", buffer: replacement });
    await page.getByTestId("picked-photos").waitFor();
    await page.locator(`img[src$="old-photo.jpg"]`).locator("..").getByRole("button", { name: "Delete", exact: true }).click();
    await page.getByTestId("fill-from-photos").click();
    await page.waitForFunction((oldPath) => document.querySelector('input[name="thumbPath"]')?.value !== oldPath, oldThumb);
    // Submit the old crop immediately, with no render in between to restore the fresh one.
    await page.locator('input[name="thumbPath"]').evaluate((input, oldPath) => { input.value = oldPath; }, oldThumb);
    await page.getByTestId("save-product").click();
    await page.waitForURL(/\/en\/catalog(?:\?|$)/, { timeout: 30_000 });

    assert.equal((await sql.query("SELECT thumb_path FROM products WHERE id=$1", [productId])).rows[0].thumb_path, "", "the obsolete crop is cleared");
    const currentImages = (await sql.query("SELECT path FROM product_images WHERE product_id=$1 ORDER BY sort_order,id", [productId])).rows;
    assert.equal(currentImages.length, 1);
    paths.add(currentImages[0].path);

    const response = await context.request.get(`${BASE}/api/orders/${orderId}/export?format=xlsx&doc=proforma&locale=en`);
    assert.equal(response.status(), 200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await response.body());
    const images = workbook.worksheets[0].getImages();
    assert.ok(images.length > 0, "the invoice embeds the current catalog photo");
    const embedded = workbook.getImage(images[0].imageId);
    const stats = await sharp(Buffer.from(embedded.buffer)).stats();
    assert.ok(stats.channels[1].mean > stats.channels[0].mean + 50, "the embedded pixels are the green replacement, not the old red crop");

    await page.goto(`${BASE}/en/orders/${orderId}/proforma`);
    const thumb = page.getByTestId("proforma-thumb").first();
    await thumb.waitFor();
    const display = await thumb.evaluate((image) => ({
      width: image.getBoundingClientRect().width,
      height: image.getBoundingClientRect().height,
      objectFit: getComputedStyle(image).objectFit,
    }));
    assert.deepEqual(display, { width: 64, height: 64, objectFit: "contain" }, "64px thumbnails show the whole product without cover cropping");
    await context.close();
  } finally {
    if (orderId) {
      await sql.query("DELETE FROM order_items WHERE order_id=$1", [orderId]);
      await sql.query("DELETE FROM order_events WHERE order_id=$1", [orderId]);
      await sql.query("DELETE FROM orders WHERE id=$1", [orderId]);
    }
    if (clientId) await sql.query("DELETE FROM contacts WHERE id=$1", [clientId]);
    if (productId) {
      const images = (await sql.query("SELECT path FROM product_images WHERE product_id=$1", [productId])).rows;
      for (const image of images) paths.add(image.path);
      await sql.query("DELETE FROM product_suppliers WHERE product_id=$1", [productId]);
      await sql.query("DELETE FROM products WHERE id=$1", [productId]);
    }
    for (const publicPath of paths) await rm(path.join(UPLOADS, publicPath.replace(/^\/uploads\//, "")), { force: true });
    await browser.close();
    await sql.end();
  }
});


test("an existing stale thumbnail is bypassed without editing the product", { timeout: 120_000 }, async () => {
  const browser = await chromium.launch();
  const sql = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await sql.connect();
  let orderId, productId, clientId;
  const paths = new Set();
  try {
    const account = (await sql.query("SELECT id,company_id FROM users WHERE email=$1", [EMAIL])).rows[0];
    const company = account.company_id;
    const oldImage = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 220, g: 0, b: 0 } } }).jpeg().toBuffer();
    const currentImage = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 0, g: 220, b: 0 } } }).jpeg().toBuffer();
    await mkdir(path.join(UPLOADS, `c${company}`), { recursive: true });
    const oldThumb = `/uploads/c${company}/thumb-existing-old.jpg`;
    const currentPhoto = `/uploads/c${company}/current-photo.jpg`;
    paths.add(oldThumb);
    paths.add(currentPhoto);
    await writeFile(path.join(UPLOADS, `c${company}`, "thumb-existing-old.jpg"), oldImage);
    await writeFile(path.join(UPLOADS, `c${company}`, "current-photo.jpg"), currentImage);

    const category = (await sql.query("SELECT id FROM categories WHERE company_id=$1 ORDER BY id LIMIT 1", [company])).rows[0].id;
    productId = (await sql.query(
      "INSERT INTO products(company_id,category_id,sku,name_en,name_zh,thumb_path,price,currency,sell_price,sell_currency) VALUES ($1,$2,'THUMB-EXISTING-QA','Existing Thumbnail QA','', $3,10,'USD',10,'USD') RETURNING id",
      [company, category, oldThumb],
    )).rows[0].id;
    await sql.query("INSERT INTO product_images(company_id,product_id,path,sort_order,created_at) VALUES ($1,$2,$3,0,'2030-01-01 00:00:00')", [company, productId, currentPhoto]);
    clientId = (await sql.query("INSERT INTO contacts(company_id,type,company_name) VALUES ($1,'client','Existing Thumbnail QA Client') RETURNING id", [company])).rows[0].id;
    orderId = (await sql.query(
      "INSERT INTO orders(company_id,order_number,client_id,status,display_currency,secondary_currency,rates_snapshot,created_by) VALUES ($1,'THUMB-EXISTING-QA',$2,'confirmed','USD','CNY','{\"USD\":1,\"CNY\":0.14}',$3) RETURNING id",
      [company, clientId, account.id],
    )).rows[0].id;
    await sql.query(
      `INSERT INTO order_items(company_id,order_id,product_id,quantity,unit_price_snapshot,sell_price_snapshot,currency_snapshot,sell_currency_snapshot,moq_snapshot,line_total,line_cbm,line_weight_kg)
       VALUES ($1,$2,$3,10,10,10,'USD','USD',1,100,1,1)`,
      [company, orderId, productId],
    );

    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${BASE}/en/login`);
    await page.fill('input[name="email"]', EMAIL);
    await page.fill('input[name="password"]', PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL(/catalog/, { timeout: 30_000 });

    const response = await context.request.get(`${BASE}/api/orders/${orderId}/export?format=xlsx&doc=proforma&locale=en`);
    assert.equal(response.status(), 200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await response.body());
    const images = workbook.worksheets[0].getImages();
    assert.ok(images.length > 0);
    const embedded = workbook.getImage(images[0].imageId);
    const stats = await sharp(Buffer.from(embedded.buffer)).stats();
    assert.ok(stats.channels[1].mean > stats.channels[0].mean + 50, "the new export uses the newer catalog photo, not the old stored crop");

    await page.goto(`${BASE}/en/orders/${orderId}/edit`);
    const orderThumb = page.getByTestId("thumb-THUMB-EXISTING-QA").locator("img");
    await orderThumb.waitFor();
    assert.match(await orderThumb.getAttribute("src"), /current-photo\.jpg/, "the order editor uses the same current photo as the export");

    const oldThumbFile = path.join(UPLOADS, `c${company}`, "thumb-existing-old.jpg");
    await utimes(oldThumbFile, new Date("2035-01-01T00:00:00Z"), new Date("2035-01-01T00:00:00Z"));
    await page.goto(`${BASE}/en/orders/${orderId}/edit`);
    await orderThumb.waitFor();
    assert.match(await orderThumb.getAttribute("src"), /thumb-existing-old\.jpg/, "a newer crop is deliberately preserved");

    await page.goto(`${BASE}/en/catalog/${productId}/edit`);
    await page.getByTestId("use-current-photo").click();
    assert.equal(await page.getByTestId("use-current-photo").getAttribute("aria-pressed"), "true");
    await page.getByTestId("save-product").click();
    await page.waitForURL(/\/en\/catalog(?:\?|$)/, { timeout: 30_000 });
    assert.equal((await sql.query("SELECT thumb_path FROM products WHERE id=$1", [productId])).rows[0].thumb_path, "", "the explicit choice clears the saved crop");
    assert.equal((await sql.query("SELECT COUNT(*)::int AS count FROM product_images WHERE product_id=$1", [productId])).rows[0].count, 1, "the catalog photo is not deleted");

    await page.goto(`${BASE}/en/orders/${orderId}/edit`);
    await orderThumb.waitFor();
    assert.match(await orderThumb.getAttribute("src"), /current-photo\.jpg/, "clearing the crop updates the existing order without removing and re-adding its line");
    await context.close();
  } finally {
    if (orderId) {
      await sql.query("DELETE FROM order_items WHERE order_id=$1", [orderId]);
      await sql.query("DELETE FROM order_events WHERE order_id=$1", [orderId]);
      await sql.query("DELETE FROM orders WHERE id=$1", [orderId]);
    }
    if (clientId) await sql.query("DELETE FROM contacts WHERE id=$1", [clientId]);
    if (productId) {
      await sql.query("DELETE FROM product_suppliers WHERE product_id=$1", [productId]);
      await sql.query("DELETE FROM products WHERE id=$1", [productId]);
    }
    for (const publicPath of paths) await rm(path.join(UPLOADS, publicPath.replace(/^\/uploads\//, "")), { force: true });
    await browser.close();
    await sql.end();
  }
});
