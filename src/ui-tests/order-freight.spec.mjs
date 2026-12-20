/** Run against the disposable CI database and production server, after seeding. */
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import ExcelJS from "exceljs";
import pg from "pg";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const EMAIL = process.env.UI_TEST_EMAIL ?? "admin@example.com";
const PASSWORD = process.env.UI_TEST_PASSWORD ?? "change-me";
const executablePath = process.env.CHROMIUM_PATH ?? (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);

async function select(page, testId, label) {
  await page.getByTestId(testId).click();
  await page.getByRole("option", { name: label, exact: true }).click();
}

async function snapshots(sql, orderId) {
  return (await sql.query("SELECT id,quote_snapshot,metrics_snapshot,result_snapshot FROM order_freight_estimates WHERE order_id=$1 ORDER BY id", [orderId])).rows;
}

async function waitForSnapshots(sql, orderId, count) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const rows = await snapshots(sql, orderId);
    if (rows.length === count) return rows;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.fail(`expected ${count} freight snapshots`);
}

async function proformaText(context, orderId) {
  const response = await context.request.get(`${BASE}/api/orders/${orderId}/export?format=xlsx&doc=proforma&locale=en`);
  assert.equal(response.status(), 200);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await response.body());
  return workbook.worksheets.map((sheet) => sheet.getSheetValues().flatMap((row) => Array.isArray(row) ? row.map((cell) => typeof cell === "object" && cell !== null && "text" in cell ? cell.text : cell) : [])).join("\n");
}

test("order freight is calculated, snapshotted and kept apart from the commercial invoice", { timeout: 240_000 }, async () => {
  const browser = await chromium.launch(executablePath ? { executablePath } : {});
  const sql = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await sql.connect();
  const stamp = `FR-${Date.now()}`;
  const skuA = `${stamp}-A`;
  const skuB = `${stamp}-B`;
  let companyId, categoryId, productA, productB, clientId, orderId, catalogProductId;
  const pageErrors = [];
  try {
    const { rows: [account] } = await sql.query("SELECT id,company_id FROM users WHERE email=$1", [EMAIL]);
    companyId = account.company_id;
    categoryId = (await sql.query("INSERT INTO categories (company_id,name_en,name_zh) VALUES ($1,$2,'运费测试') RETURNING id", [companyId, `${stamp} Freight QA`])).rows[0].id;
    productA = (await sql.query(
      `INSERT INTO products (company_id,category_id,sku,name_en,name_zh,price,currency,sell_price,sell_currency,moq,qty_per_box,cbm,weight_kg)
       VALUES ($1,$2,$3,'Freight QA A','运费甲',10,'USD',10,'USD',100,100,0.05,10) RETURNING id`,
      [companyId, categoryId, skuA],
    )).rows[0].id;
    productB = (await sql.query(
      `INSERT INTO products (company_id,category_id,sku,name_en,name_zh,price,currency,sell_price,sell_currency,moq,qty_per_box,cbm,weight_kg)
       VALUES ($1,$2,$3,'Freight QA B','运费乙',20,'USD',20,'USD',50,50,0.02,2) RETURNING id`,
      [companyId, categoryId, skuB],
    )).rows[0].id;
    clientId = (await sql.query("INSERT INTO contacts (company_id,type,company_name) VALUES ($1,'client',$2) RETURNING id", [companyId, `${stamp} Client`])).rows[0].id;

    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.goto(`${BASE}/en/login`);
    await page.fill('input[name="email"]', EMAIL);
    await page.fill('input[name="password"]', PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL(/catalog/, { timeout: 30_000 });

    await page.goto(`${BASE}/en/orders/new`);
    await page.locator("#clientId").click();
    await page.getByRole("option", { name: `${stamp} Client`, exact: true }).click();
    await page.getByTestId("open-picker").click();
    await page.getByTestId(`picker-${skuA}`).click();
    await page.getByTestId(`picker-${skuB}`).click();
    await page.getByTestId("picker-add").click();
    await page.getByTestId(`line-${skuA}`).waitFor();
    await page.getByTestId("freight-estimate-toggle").click();
    await page.getByTestId("freight-add").click();
    await page.getByTestId("freight-destination").selectOption("BR");
    await page.getByTestId("freight-mode").selectOption("lcl");
    await page.getByTestId("freight-rate").fill("1000");
    await page.getByTestId("freight-currency").selectOption("USD");
    await page.getByTestId("freight-date").fill("2026-12-20");
    await page.locator("#freight-note").fill(stamp);
    await page.getByTestId("freight-amount").filter({ hasText: "70.00 USD" }).waitFor();
    await page.getByTestId(`step-up-${skuA}`).click();
    await page.getByTestId("freight-amount").filter({ hasText: "120.00 USD" }).waitFor();
    await page.getByRole("button", { name: "Save as Draft", exact: true }).click();
    await page.waitForURL(/\/en\/orders\/\d+$/, { timeout: 30_000 });
    orderId = Number(page.url().match(/orders\/(\d+)/)[1]);
    let saved = await waitForSnapshots(sql, orderId, 1);
    assert.equal(JSON.parse(saved[0].result_snapshot).amount, 120);
    assert.ok(Math.abs(JSON.parse(saved[0].metrics_snapshot).totalCbm - 0.12) < 1e-12);
    assert.equal(JSON.parse(saved[0].quote_snapshot).amount, 1000);

    await page.getByRole("button", { name: "Confirm Order", exact: true }).click();
    await page.getByText("Confirmed", { exact: true }).first().waitFor({ timeout: 15_000 });
    const invoiceBefore = await proformaText(context, orderId);

    await page.goto(`${BASE}/en/orders/${orderId}`);
    await page.getByTestId("freight-rate").fill("1200");
    await page.getByTestId("freight-save").click();
    saved = await waitForSnapshots(sql, orderId, 2);
    assert.equal(JSON.parse(saved[1].result_snapshot).amount, 144);
    assert.equal(JSON.parse(saved[0].result_snapshot).amount, 120, "the first snapshot is immutable");

    await page.reload();
    await page.getByTestId("packing-card-toggle").click();
    await page.getByTestId(`cbm-${productA}`).fill("0.06");
    await page.getByTestId("packing-save").click();
    saved = await waitForSnapshots(sql, orderId, 3);
    assert.equal(JSON.parse(saved[2].result_snapshot).amount, 168, "factory packing recalculates the same quote");
    assert.equal(JSON.parse(saved[1].result_snapshot).amount, 144, "the pre-packing snapshot is retained");

    await page.reload();
    const { rows: [order] } = await sql.query("SELECT display_currency FROM orders WHERE id=$1", [orderId]);
    await page.getByTestId("section-expenses-toggle").click();
    const expense = page.getByTestId("expense-form");
    await expense.locator('input[name="amount"]').fill("200");
    await expense.locator('input[name="currency"]').fill(order.display_currency);
    await expense.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByTestId("expense-list").filter({ hasText: "200.00" }).waitFor();
    assert.equal((await snapshots(sql, orderId)).length, 3, "an actual expense is not a new estimate");
    await page.reload();
    await page.getByTestId("freight-actual").filter({ hasText: "200.00" }).waitFor();

    await page.getByTestId("freight-mode").selectOption("fcl");
    await page.getByTestId("freight-rate").fill("3400");
    await page.getByTestId("freight-containers").fill("1");
    await page.getByTestId("freight-save").click();
    saved = await waitForSnapshots(sql, orderId, 4);
    assert.equal(JSON.parse(saved[3].result_snapshot).amount, 3400, "FCL is a whole-container charge");

    await page.reload();
    await page.getByTestId("freight-mode").selectOption("air");
    await page.getByTestId("freight-rate").fill("10");
    await page.getByTestId("freight-divisor").fill("6000");
    await page.getByTestId("freight-save").click();
    saved = await waitForSnapshots(sql, orderId, 5);
    assert.equal(JSON.parse(saved[4].result_snapshot).amount, 233.33, "air uses volumetric chargeable weight");
    assert.equal(JSON.parse(saved[2].result_snapshot).amount, 168);
    assert.equal(await proformaText(context, orderId), invoiceBefore, "freight and expenses never rewrite the proforma");

    await page.reload();
    assert.equal(await page.getByTestId("freight-history").locator("ol > li").count(), 5);
    await mkdir("artifacts/order-freight", { recursive: true });
    await page.getByTestId("freight-estimate").scrollIntoViewIfNeeded();
    await page.screenshot({ path: "artifacts/order-freight/desktop.png", fullPage: true, caret: "initial" });
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.getByTestId("freight-estimate").scrollIntoViewIfNeeded();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no overflow at ${width}px`);
      await page.screenshot({ path: `artifacts/order-freight/mobile-${width}.png`, fullPage: true, caret: "initial" });
    }
    await page.goto(`${BASE}/zh/orders/${orderId}`);
    await page.getByTestId("freight-estimate").waitFor();
    await page.screenshot({ path: "artifacts/order-freight/mobile-zh.png", fullPage: true, caret: "initial" });

    await page.goto(`${BASE}/en/settings`);
    await page.getByTestId("shipping-rates").waitFor();
    assert.equal(await page.getByTestId("ship-save").count(), 0, "Settings has no second freight-rate editor");
    await page.goto(`${BASE}/en/catalog/new`);
    assert.equal(await page.getByTestId("landed-cost").count(), 0);
    assert.equal(await page.getByTestId("freight-estimate").count(), 0);
    await page.fill('input[name="nameEn"]', `${stamp} Duty Product`);
    await page.fill('input[name="price"]', "10");
    await page.getByTestId("export-disclosure").click();
    await select(page, "export-destination", "Brazil");
    await page.getByTestId("import-duty").fill("0");
    await page.getByTestId("save-product").click();
    await page.waitForURL(/\/catalog(\?|$)/, { timeout: 30_000 });
    const savedDuty = (await sql.query("SELECT id,import_duty_pct_br,export_destination FROM products WHERE company_id=$1 AND name_en=$2", [companyId, `${stamp} Duty Product`])).rows[0];
    catalogProductId = savedDuty.id;
    assert.equal(Number(savedDuty.import_duty_pct_br), 0);
    assert.equal(savedDuty.export_destination, "BR");
    assert.deepEqual(pageErrors, []);
    await context.close();
  } finally {
    if (orderId) {
      await sql.query("DELETE FROM order_expenses WHERE order_id=$1", [orderId]);
      await sql.query("DELETE FROM order_payments WHERE order_id=$1", [orderId]);
      await sql.query("DELETE FROM order_items WHERE order_id=$1", [orderId]);
      await sql.query("DELETE FROM order_events WHERE order_id=$1", [orderId]);
      await sql.query("DELETE FROM orders WHERE id=$1", [orderId]);
    }
    if (companyId) await sql.query("DELETE FROM shipping_rates WHERE company_id=$1 AND note=$2", [companyId, stamp]);
    for (const productId of [productA, productB, catalogProductId]) {
      if (!productId) continue;
      await sql.query("DELETE FROM product_suppliers WHERE product_id=$1", [productId]);
      await sql.query("DELETE FROM product_images WHERE product_id=$1", [productId]);
      await sql.query("DELETE FROM products WHERE id=$1", [productId]);
    }
    if (clientId) await sql.query("DELETE FROM contacts WHERE id=$1", [clientId]);
    if (categoryId) await sql.query("DELETE FROM categories WHERE id=$1", [categoryId]);
    await sql.end();
    await browser.close();
  }
});
