/** 0110/1039 integration against the real app, database, downloads and history. */
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import ExcelJS from "exceljs";
import pg from "pg";
import { openOrderSection } from "./order-section.mjs";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const EMAIL = process.env.UI_TEST_EMAIL ?? "admin@example.com";
const PASSWORD = process.env.UI_TEST_PASSWORD ?? "change-me";

function pdfBytes(size) {
  let prefix = "%PDF-1.4\n";
  const offsets = [];
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>",
    "<< /Length 0 >>\nstream\n\nendstream",
  ];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(prefix));
    prefix += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const footer = (offset) => `xref\n0 5\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${String(offset).padStart(10, "0")}\n%%EOF\n`;
  const xrefOffset = size - Buffer.byteLength(footer(0));
  const bytes = Buffer.alloc(size, 32);
  bytes.write(`${prefix}%`);
  bytes[xrefOffset - 1] = 10;
  bytes.write(footer(xrefOffset), xrefOffset);
  return bytes;
}

async function workbookText(response) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await response.body());
  const out = [];
  for (const ws of wb.worksheets) {
    const text = [];
    ws.eachRow((row) => row.eachCell((cell) => text.push(String(cell.value ?? ""))));
    out.push(text.join(" | "));
  }
  return out.join("\n");
}

test("1039 records evidence without fapiao, gates customs exports and rejects crafted rebate", { timeout: 240_000 }, async () => {
  const sql = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await sql.connect();
  const browser = await chromium.launch();
  const scratch = await mkdtemp(path.join(os.tmpdir(), "market-ui-"));
  let account, orderId, clientId, categoryId, firstProduct, secondProduct;
  const stamp = `market-${Date.now()}`;
  try {
    account = (await sql.query("SELECT id,company_id FROM users WHERE email=$1", [EMAIL])).rows[0];
    clientId = (await sql.query("INSERT INTO contacts(company_id,type,company_name) VALUES ($1,'client',$2) RETURNING id", [account.company_id, stamp])).rows[0].id;
    categoryId = (await sql.query("INSERT INTO categories(company_id,name_en,name_zh) VALUES ($1,'QA','测试') RETURNING id", [account.company_id])).rows[0].id;
    firstProduct = (await sql.query(
      "INSERT INTO products(company_id,sku,name_en,name_zh,category_id,price,currency,qty_per_box) VALUES ($1,'MKT-A','Product A','产品A',$2,100000,'USD',1) RETURNING id",
      [account.company_id, categoryId],
    )).rows[0].id;
    secondProduct = (await sql.query(
      "INSERT INTO products(company_id,sku,name_en,name_zh,category_id,price,currency,qty_per_box) VALUES ($1,'MKT-B','Product B','产品B',$2,50000,'USD',1) RETURNING id",
      [account.company_id, categoryId],
    )).rows[0].id;
    orderId = (await sql.query(
      "INSERT INTO orders(company_id,order_number,client_id,created_by,status,display_currency,secondary_currency,rates_snapshot,customs_declaration_no,export_date) VALUES ($1,$2,$3,$4,'confirmed','USD','CNY','{\"USD\":1,\"CNY\":0.14}','310120261234567890','2026-06-15') RETURNING id",
      [account.company_id, stamp, clientId, account.id],
    )).rows[0].id;
    for (const [productId, price] of [[firstProduct, 100000], [secondProduct, 50000]]) {
      await sql.query(
        `INSERT INTO order_items(company_id,order_id,product_id,quantity,unit_price_snapshot,currency_snapshot,sell_currency_snapshot,moq_snapshot,line_total,line_cbm,line_weight_kg,cartons_snapshot)
         VALUES ($1,$2,$3,1,$4,'USD','USD',1,$5,0.1,1,1)`,
        [account.company_id, orderId, productId, price, price],
      );
    }

    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${BASE}/en/login`);
    await page.fill('input[name="email"]', EMAIL);
    await page.fill('input[name="password"]', PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL(/catalog/, { timeout: 30_000 });

    const customsUrl = `${BASE}/api/orders/${orderId}/export?format=xlsx&doc=customs&locale=en`;
    const labelsUrl = `${BASE}/api/orders/${orderId}/export?format=pdf&doc=labels&locale=en`;
    assert.equal((await context.request.get(customsUrl)).status(), 409);
    assert.equal((await context.request.get(labelsUrl)).status(), 200, "carton labels do not depend on customs-regime gating");

    await page.goto(`${BASE}/en/orders/${orderId}`);
    await openOrderSection(page, "dossier-card");
    await page.getByTestId("customs-regime").click();
    await page.getByTestId("customs-regime-1039").click();
    assert.equal(await page.getByTestId("regime-exempt").getAttribute("aria-checked"), "true");
    assert.equal(await page.getByTestId("regime-rebate").isDisabled(), true);
    await page.getByTestId("marketTransactionNo").fill("MKT-2026-000001");
    await page.getByTestId("market-agency").getByRole("checkbox").check();
    const actionRequestPromise = page.waitForRequest((request) =>
      request.method() === "POST" && request.url().includes(`/en/orders/${orderId}`) && (request.postData() ?? "").includes("customsRegime"),
    );
    await page.getByTestId("dossier-save").click();
    const actionRequest = await actionRequestPromise;
    await page.getByTestId("dossier-save-msg").getByText("Saved.", { exact: true }).waitFor();
    const saved = (await sql.query("SELECT customs_regime,tax_regime,market_transaction_no,market_agency_export,export_date::text AS export_date FROM orders WHERE id=$1", [orderId])).rows[0];
    assert.deepEqual(saved, {
      customs_regime: "1039",
      tax_regime: "exempt",
      market_transaction_no: "MKT-2026-000001",
      market_agency_export: true,
      export_date: "2026-06-15",
    });
    const history = (await sql.query("SELECT payload FROM order_events WHERE order_id=$1 AND kind='dossier' ORDER BY id DESC LIMIT 1", [orderId])).rows[0].payload;
    for (const field of ["customsRegime", "marketTransactionNo", "marketAgencyExport"]) assert.ok(history.includes(field), `history includes ${field}`);

    const actionBody = actionRequest.postData() ?? "";
    const craftedBody = actionBody.replace('"taxRegime":"exempt"', '"taxRegime":"rebate"');
    assert.notEqual(craftedBody, actionBody, "the captured action can be changed into a crafted 1039+rebate request");
    const crafted = await context.request.post(actionRequest.url(), {
      headers: actionRequest.headers(),
      data: craftedBody,
    });
    assert.match(await crafted.text(), /invalid_market_rebate/);
    assert.equal((await sql.query("SELECT tax_regime FROM orders WHERE id=$1", [orderId])).rows[0].tax_regime, "exempt");

    for (const kind of [
      "customs_declaration",
      "market_transaction_list",
      "market_product_recognition",
      "market_operator_filing",
      "market_exemption_filing",
      "market_agency_export_agreement",
      "market_agent_export_certificate",
    ]) {
      const response = await context.request.post(`${BASE}/api/orders/${orderId}/dossier-document`, {
        multipart: { kind, file: { name: `${kind}.pdf`, mimeType: "application/pdf", buffer: pdfBytes(1024) } },
      });
      assert.equal(response.status(), 200, `${kind} uploads through the controlled document flow`);
    }
    await page.reload();
    await openOrderSection(page, "dossier-card");
    assert.match(await page.getByTestId("dossier-card").innerText(), /Dossier complete/);
    assert.match(await page.getByTestId("market-filing-month").innerText(), /2026-07/);
    assert.match(await page.getByTestId("market-ceiling").innerText(), /150,000.00/);
    assert.equal(await page.getByTestId("dossier-banner-risk").count(), 0, "no 0110 fapiao warning appears under 1039");
    await openOrderSection(page, "section-changelog");
    const changelog = await page.getByTestId("section-changelog").innerText();
    assert.match(changelog, /Customs regime/);
    assert.match(changelog, /Market procurement transaction no./);
    assert.match(changelog, /Agency export/);

    const workbook = await workbookText(await context.request.get(customsUrl));
    assert.match(workbook, /市场采购 1039/);
    assert.match(workbook, /MKT-2026-000001/);
    assert.ok(!workbook.includes("一般贸易"), "1039 workbook never retains hard-coded general trade");

    const zip = await context.request.get(`${BASE}/api/export/dossier?order=${orderId}&locale=en`);
    assert.equal(zip.status(), 200);
    const zipPath = path.join(scratch, "dossier.zip");
    await writeFile(zipPath, await zip.body());
    const manifest = JSON.parse(execFileSync("unzip", ["-p", zipPath, "*/manifest.json"], { encoding: "utf8" }));
    assert.equal(manifest.version, 2);
    assert.equal(manifest.customsRegime, "1039");
    assert.equal(manifest.regime, "exempt");
    assert.equal(manifest.marketTransactionNo, "MKT-2026-000001");
    const readme = execFileSync("unzip", ["-p", zipPath, "*/README.txt"], { encoding: "utf8" });
    assert.match(readme, /1039 market-procurement evidence pack/);
    assert.ok(!readme.includes("36 months from export"));

    await sql.query("UPDATE orders SET status='shipped' WHERE id=$1", [orderId]);
    await page.goto(`${BASE}/en/followup`);
    const shipment = page.getByTestId("followup-shipment").filter({ hasText: stamp });
    await shipment.waitFor();
    assert.match(await shipment.innerText(), /1039/);
    assert.equal(await shipment.getByTestId("followup-docs").innerText(), "7/7");

    await sql.query("UPDATE order_items SET unit_price_snapshot=100000.005 WHERE order_id=$1 AND product_id=$2", [orderId, firstProduct]);
    assert.equal((await context.request.get(customsUrl)).status(), 409);
    await sql.query("UPDATE order_items SET unit_price_snapshot=100000 WHERE order_id=$1 AND product_id=$2", [orderId, firstProduct]);
    await sql.query("UPDATE orders SET display_currency='ZZZ',rates_snapshot='{\"USD\":1}' WHERE id=$1", [orderId]);
    const unverifiable = await context.request.get(customsUrl);
    assert.equal(unverifiable.status(), 409);
    assert.equal((await unverifiable.json()).error, "market_value_unverifiable");
    await context.close();
  } finally {
    if (orderId) {
      await sql.query("DELETE FROM followup_cards WHERE order_id=$1", [orderId]);
      await sql.query("DELETE FROM order_documents WHERE order_id=$1", [orderId]);
      await sql.query("DELETE FROM order_events WHERE order_id=$1", [orderId]);
      await sql.query("DELETE FROM order_items WHERE order_id=$1", [orderId]);
      await sql.query("DELETE FROM orders WHERE id=$1", [orderId]);
    }
    if (firstProduct || secondProduct) {
      await sql.query("DELETE FROM product_suppliers WHERE product_id=ANY($1)", [[firstProduct, secondProduct].filter(Boolean)]);
      await sql.query("DELETE FROM products WHERE id=ANY($1)", [[firstProduct, secondProduct].filter(Boolean)]);
    }
    if (categoryId) await sql.query("DELETE FROM categories WHERE id=$1", [categoryId]);
    if (clientId) await sql.query("DELETE FROM contacts WHERE id=$1", [clientId]);
    await browser.close();
    await sql.end();
    await rm(scratch, { recursive: true, force: true });
  }
});
