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

async function waitFor(sql, query, params) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const result = await sql.query(query, params);
    if (result.rows[0]) return result.rows[0];
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.fail("timed out waiting for saved legal entity");
}

test("two issuers share catalog and follow-up while documents and books stay separate", { timeout: 240_000 }, async () => {
  const browser = await chromium.launch(executablePath ? { executablePath } : {});
  const sql = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await sql.connect();
  const stamp = `LE-${Date.now()}`;
  let companyId, primaryId, secondaryId, productId, clientId, categoryId, primaryOrderId, secondaryOrderId, primaryBankId, secondaryBankId;
  let oldPrimaryName = "";
  const orderIds = [];
  try {
    const { rows: [account] } = await sql.query("SELECT id,company_id FROM users WHERE email=$1", [EMAIL]);
    companyId = account.company_id;
    primaryId = (await sql.query("SELECT id FROM legal_entities WHERE company_id=$1 AND is_primary=true", [companyId])).rows[0].id;
    oldPrimaryName = (await sql.query("SELECT company_name FROM legal_entities WHERE id=$1", [primaryId])).rows[0].company_name;
    await sql.query("UPDATE legal_entities SET company_name=$2 WHERE id=$1", [primaryId, `Primary Seller ${stamp}`]);
    await sql.query("UPDATE company_profile SET company_name=$2 WHERE company_id=$1", [companyId, `Primary Seller ${stamp}`]);
    categoryId = (await sql.query("INSERT INTO categories (company_id,name_en,name_zh) VALUES ($1,$2,'共享测试') RETURNING id", [companyId, `${stamp} Shared`])).rows[0].id;
    productId = (await sql.query(
      `INSERT INTO products (company_id,category_id,sku,name_en,name_zh,price,currency,sell_price,sell_currency,moq,qty_per_box,cbm,weight_kg)
       VALUES ($1,$2,$3,'Shared Legal Product','共享产品',10,'USD',10,'USD',100,100,0.05,10) RETURNING id`,
      [companyId, categoryId, `${stamp}-PRODUCT`],
    )).rows[0].id;
    clientId = (await sql.query("INSERT INTO contacts (company_id,type,company_name) VALUES ($1,'client',$2) RETURNING id", [companyId, `${stamp} Shared Client`])).rows[0].id;

    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await page.goto(`${BASE}/en/login`);
    await page.fill('input[name="email"]', EMAIL);
    await page.fill('input[name="password"]', PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL(/catalog/, { timeout: 30_000 });

    await page.goto(`${BASE}/en/settings`);
    await page.getByTestId("add-legal-entity").locator("summary").click();
    await page.locator("#entity-name").fill(`Second Issuer ${stamp}`);
    await page.locator("#entity-code").fill("BQA");
    await page.locator("#entity-prefix").fill("B-");
    await page.locator("#entity-color").selectOption("blue");
    await page.getByTestId("entity-company-name").fill(`Second Legal Seller ${stamp}`);
    await page.getByTestId("entity-tax-id").fill("SECOND-TAX-QA");
    await page.locator("#entity-phone").fill("+86 100 0000 0000");
    await page.locator("#entity-email").fill("second-qa@example.com");
    await page.locator("#entity-website").fill("https://second-qa.example.com");
    await page.getByTestId("entity-address").fill("Second QA business address\nBuilding 2, Yiwu");
    await page.getByTestId("legal-entity-save").click();
    const secondary = await waitFor(sql, "SELECT id FROM legal_entities WHERE company_id=$1 AND name=$2", [companyId, `Second Issuer ${stamp}`]);
    secondaryId = secondary.id;
    const createdProfile = (await sql.query("SELECT company_name,tax_id,address_lines,phone,email,website FROM legal_entities WHERE id=$1", [secondaryId])).rows[0];
    createdProfile.address_lines = createdProfile.address_lines.replaceAll("\r\n", "\n");
    assert.deepEqual(createdProfile, {
      company_name: `Second Legal Seller ${stamp}`,
      tax_id: "SECOND-TAX-QA",
      address_lines: "Second QA business address\nBuilding 2, Yiwu",
      phone: "+86 100 0000 0000",
      email: "second-qa@example.com",
      website: "https://second-qa.example.com",
    });
    await page.reload();
    await page.getByTestId(`legal-entity-tab-${secondaryId}`).click();
    const profileForm = page.locator(`form:has(input[name="legalEntityId"][value="${secondaryId}"])`);
    await profileForm.locator('input[name="companyName"]').fill(`Second Legal Seller ${stamp}`);
    await profileForm.locator('input[name="taxId"]').fill("SECOND-TAX-QA");
    await profileForm.getByRole("button", { name: "Save", exact: true }).click();
    await waitFor(sql, "SELECT id FROM legal_entities WHERE id=$1 AND company_name=$2", [secondaryId, `Second Legal Seller ${stamp}`]);

    primaryBankId = (await sql.query("INSERT INTO bank_accounts (company_id,legal_entity_id,label,bank_name,account_name,account_number,currency,is_default) VALUES ($1,$2,'Primary QA Bank','Primary Bank','Primary Seller','PRIMARY-123','USD',true) RETURNING id", [companyId, primaryId])).rows[0].id;
    secondaryBankId = (await sql.query("INSERT INTO bank_accounts (company_id,legal_entity_id,label,bank_name,account_name,account_number,currency,is_default) VALUES ($1,$2,'Second QA Bank','Second Bank','Second Seller','SECOND-456','USD',true) RETURNING id", [companyId, secondaryId])).rows[0].id;

    async function createOrder(issuerId) {
      await page.goto(`${BASE}/en/orders/new`);
      await page.getByTestId("order-issuer").selectOption(String(issuerId));
      await page.locator("#clientId").click();
      await page.getByRole("option", { name: `${stamp} Shared Client`, exact: true }).click();
      await page.getByTestId("open-picker").click();
      await page.getByTestId(`picker-${stamp}-PRODUCT`).click();
      await page.getByTestId("picker-add").click();
      await page.getByRole("button", { name: "Save as Draft", exact: true }).click();
      await page.waitForURL(/\/en\/orders\/\d+$/, { timeout: 30_000 });
      const id = Number(page.url().match(/orders\/(\d+)/)[1]);
      orderIds.push(id);
      await page.getByRole("button", { name: "Confirm Order", exact: true }).click();
      await page.getByText("Confirmed", { exact: true }).first().waitFor({ timeout: 15_000 });
      return id;
    }

    primaryOrderId = await createOrder(primaryId);
    secondaryOrderId = await createOrder(secondaryId);
    assert.match((await sql.query("SELECT order_number FROM orders WHERE id=$1", [secondaryOrderId])).rows[0].order_number, /^B-ORD-/, "the entity prefix applies to new documents");
    assert.equal((await sql.query("SELECT COUNT(DISTINCT product_id)::int AS n FROM order_items WHERE order_id=ANY($1)", [orderIds])).rows[0].n, 1, "both issuers use the same shared product");

    await page.goto(`${BASE}/en/orders/${primaryOrderId}/proforma`);
    assert.match(await page.getByTestId("vendor-name").innerText(), new RegExp(`Primary Seller ${stamp}`));
    assert.match(await page.getByTestId("proforma-bank-details").innerText(), /PRIMARY-123/);
    await page.goto(`${BASE}/en/orders/${secondaryOrderId}/proforma`);
    assert.match(await page.getByTestId("vendor-name").innerText(), new RegExp(`Second Legal Seller ${stamp}`));
    assert.match(await page.getByTestId("proforma-bank-details").innerText(), /SECOND-456/);
    await sql.query("UPDATE legal_entities SET company_name='Changed live seller name' WHERE id=$1", [secondaryId]);
    await page.reload();
    assert.match(await page.getByTestId("vendor-name").innerText(), new RegExp(`Second Legal Seller ${stamp}`), "confirmation freezes the seller header");
    await page.goto(`${BASE}/en/orders/${secondaryOrderId}/edit`);
    assert.equal(await page.getByTestId("order-issuer").isDisabled(), true, "confirmed orders lock the issuer");
    await assert.rejects(sql.query("UPDATE orders SET bank_account_id=$1 WHERE id=$2", [primaryBankId, secondaryOrderId]), (error) => error.code === "23503", "the database rejects a cross-company bank");

    await page.goto(`${BASE}/en/followup`);
    await page.locator(`[data-testid="followup-issuer"][data-issuer="${secondaryId}"]`).first().waitFor();
    assert.ok(await page.locator(`[data-testid="followup-issuer"][data-issuer="${primaryId}"]`).count() > 0);
    await page.getByTestId(`followup-filter-entity-${secondaryId}`).click();
    assert.ok(await page.locator(`[data-testid="followup-issuer"][data-issuer="${secondaryId}"]`).count() > 0);
    assert.equal(await page.locator(`[data-testid="followup-issuer"][data-issuer="${primaryId}"]`).count(), 0);
    await mkdir("artifacts/legal-entities", { recursive: true });
    await page.screenshot({ path: "artifacts/legal-entities/followup.png", fullPage: true, caret: "initial" });

    await page.goto(`${BASE}/en/finance`);
    const primaryReceivables = await page.getByTestId("receivables").innerText();
    assert.ok(primaryReceivables.includes((await sql.query("SELECT order_number FROM orders WHERE id=$1", [primaryOrderId])).rows[0].order_number));
    assert.ok(!primaryReceivables.includes("B-ORD-"), "the primary books exclude the secondary issuer");
    await page.goto(`${BASE}/en/finance?issuer=${secondaryId}`);
    const secondaryReceivables = await page.getByTestId("receivables").innerText();
    assert.ok(secondaryReceivables.includes("B-ORD-"));
    assert.ok(!secondaryReceivables.includes((await sql.query("SELECT order_number FROM orders WHERE id=$1", [primaryOrderId])).rows[0].order_number));

    const legacySeller = `Legacy Second Seller ${stamp}`;
    await sql.query("UPDATE legal_entities SET company_name=$1 WHERE id=$2", [legacySeller, secondaryId]);
    await sql.query("UPDATE orders SET parties_snapshot=NULL,customs_regime='0110' WHERE id=$1", [secondaryOrderId]);
    const customsResponse = await context.request.get(`${BASE}/api/orders/${secondaryOrderId}/export?format=xlsx&doc=customs&locale=en`);
    assert.equal(customsResponse.status(), 200);
    const customs = new ExcelJS.Workbook();
    await customs.xlsx.load(await customsResponse.body());
    assert.equal(customs.getWorksheet("inv").getCell("A2").value, legacySeller.toUpperCase(), "legacy orders use the selected issuer on customs documents");
    assert.ok(!customs.getWorksheet("inv").getCell("A2").value.includes("PRIMARY SELLER"), "the primary issuer never leaks into the secondary customs pack");
    await context.close();
  } finally {
    for (const id of orderIds) {
      await sql.query("DELETE FROM order_payments WHERE order_id=$1", [id]);
      await sql.query("DELETE FROM order_expenses WHERE order_id=$1", [id]);
      await sql.query("DELETE FROM order_items WHERE order_id=$1", [id]);
      await sql.query("DELETE FROM order_events WHERE order_id=$1", [id]);
      await sql.query("DELETE FROM orders WHERE id=$1", [id]);
    }
    for (const id of [primaryBankId, secondaryBankId]) if (id) await sql.query("DELETE FROM bank_accounts WHERE id=$1", [id]);
    if (secondaryId) await sql.query("DELETE FROM legal_entities WHERE id=$1", [secondaryId]);
    if (primaryId) {
      await sql.query("UPDATE legal_entities SET company_name=$2 WHERE id=$1", [primaryId, oldPrimaryName]);
      await sql.query("UPDATE company_profile SET company_name=$2 WHERE company_id=$1", [companyId, oldPrimaryName]);
    }
    if (productId) {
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
