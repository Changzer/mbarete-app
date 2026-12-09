/**
 * The golden path, walked end to end in a real browser: an offline capture
 * lands as a draft, the AI read (a stubbed vision API — scripts/e2e/
 * vision-stub.mjs) fills it in, the draft is promoted to a product, the
 * product goes onto an order, and the order exports as a price quote that
 * becomes a proforma invoice on confirmation. Every link is unit-tested
 * elsewhere; this is the one test that proves the chain holds — the whole
 * promise of the product is that the booth photo becomes the invoice.
 *
 * Run with `npm run test:ui` against a server on BASE_URL whose
 * MOONSHOT_BASE_URL points at the vision stub. Kept out of `npm test`,
 * which is the pure-logic suite and needs no server.
 */
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { existsSync } from "node:fs";
import test from "node:test";
import { chromium } from "playwright";
import ExcelJS from "exceljs";
import pg from "pg";
import { openOrderSection } from "./order-section.mjs";

const EXECUTABLE =
  process.env.CHROMIUM_PATH ??
  (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);
const launch = () => chromium.launch(EXECUTABLE ? { executablePath: EXECUTABLE } : {});

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const EMAIL = process.env.UI_TEST_EMAIL ?? "admin@example.com";
const PASSWORD = process.env.UI_TEST_PASSWORD ?? "change-me";

// What the vision stub reads off every photo (scripts/e2e/vision-stub.mjs).
const STUB = {
  name: "Quilted PU Leather Handbag 24cm",
  supplierCode: "AA012604240",
  hsCode: "42022200",
  cnHsCode: "4202220000",
  nameZh: "绗缝PU皮手提包",
  price: 13.08,
  moq: 24,
};

/**
 * A 100×100 red PNG, generated once with sharp — a real decodable image so
 * the thumbnail crop has pixels to cut, without a binary fixture in git.
 */
const PHOTO = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAGQAAABkCAIAAAD/gAIDAAAACXBIWXMAAAPoAAAD6AG1e1JrAAABUElEQVR4nO3XwQmAUBDE0Om/6djCv0gILLwCwrAqju3wNsIttfdbubF2Y+2Pd8td1m6s3WXN/XDfY7gba3dZu8dwlV8Iv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4AOv4COD54t6yshm4MnAAAAAElFTkSuQmCC",
  "base64",
);

async function signedIn(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${BASE}/en/login`);
  await page.fill('input[name="email"]', EMAIL);
  await page.fill('input[name="password"]', PASSWORD);
  await page.click('button[type="submit"]');
  await page.waitForURL(/catalog/, { timeout: 30_000 });
  return { context, page };
}

/** Fetch one export with the page's cookies and hand back parsed XLSX text. */
async function exportedSheet(context, orderId) {
  const response = await context.request.get(
    `${BASE}/api/orders/${orderId}/export?format=xlsx&locale=en`,
  );
  assert.equal(response.status(), 200, "export answered");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await response.body());
  const sheet = workbook.worksheets[0];
  const texts = [];
  sheet.eachRow((row) => {
    row.eachCell((cell) => {
      const value = cell.value;
      if (typeof value === "string") texts.push(value);
      else if (typeof value === "number") texts.push(value.toFixed(2));
      else if (value && typeof value === "object" && "richText" in value)
        texts.push(value.richText.map((part) => part.text).join(""));
    });
  });
  return { sheet, text: texts.join("\n") };
}

test("a booth capture becomes a product, an order, a quote and an invoice", async () => {
  const browser = await launch();
  const sql = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await sql.connect();
  try {
    const { context, page } = await signedIn(browser);

    // ── 1. The phone delivers an offline capture ─────────────────────────
    const captureId = `e2e-${Date.now()}`;
    const delivered = await context.request.post(`${BASE}/api/drafts`, {
      multipart: {
        clientId: captureId,
        capturedAt: new Date().toISOString(),
        kind: "product",
        fields: JSON.stringify({}),
        images: { name: "booth.png", mimeType: "image/png", buffer: PHOTO },
      },
    });
    assert.equal(delivered.status(), 201, "capture stored");
    const { draftId } = await delivered.json();
    assert.ok(draftId > 0, "draft id minted");

    // A replay of the same capture must be told "already have it", not doubled.
    const replay = await context.request.post(`${BASE}/api/drafts`, {
      multipart: {
        clientId: captureId,
        capturedAt: new Date().toISOString(),
        kind: "product",
        fields: JSON.stringify({}),
        images: { name: "booth.png", mimeType: "image/png", buffer: PHOTO },
      },
    });
    assert.equal(replay.status(), 200, "replay deduplicated");
    assert.equal((await replay.json()).draftId, draftId);

    // ── 2. The AI read lands on the draft ────────────────────────────────
    // readDraft runs detached from the delivery; poll the drafts page until
    // the stub's reading shows on the card.
    await page.goto(`${BASE}/en/catalog/drafts`);
    const card = page.locator('[data-testid="draft-card"]', { hasText: STUB.name }).first();
    for (let i = 0; i < 20 && !(await card.isVisible()); i++) {
      await page.waitForTimeout(500);
      await page.reload();
    }
    assert.ok(await card.isVisible(), "draft shows the AI reading");

    // ── 3. Promote the draft to a product ────────────────────────────────
    await card.locator('[data-testid="open-draft"]').click();
    await page.waitForURL(/catalog\/new\?draft=/);
    assert.equal(
      await page.locator('input[name="nameEn"]').inputValue(),
      STUB.name,
      "the reading pre-fills the form",
    );

    // The offline read also carried the factory style number and the
    // cropped thumbnail into the review form.
    assert.equal(
      await page.locator('[data-testid="supplier-code"]').inputValue(),
      STUB.supplierCode,
      "factory style number read off the photo",
    );
    // Classification can prefill while export work stays folded. A guessed
    // tariff must not silently become a saved 0% or a confirmed duty rate.
    assert.equal(await page.locator("#hsCode").inputValue(), STUB.hsCode, "HS code proposed from the photo");
    assert.equal(await page.locator('[data-testid="export-details"]').getAttribute("open"), null);
    assert.equal(await page.locator('input[name="importDutyPctBr"]').inputValue(), "");
    await page.click('[data-testid="export-disclosure"]');
    await page.click('[data-testid="export-destination"]');
    await page.getByRole("option", { name: "Brazil", exact: true }).click();
    assert.equal(await page.locator("#importDuty").inputValue(), "", "AI duty waits for an explicit choice");
    assert.match(await page.getByTestId("duty-suggestion").textContent(), /20%/);
    await page.getByTestId("use-duty-suggestion").click();
    assert.equal(await page.locator("#importDuty").inputValue(), "20");
    await page.click('[data-testid="export-disclosure"]');
    const thumbPath = await page.locator('input[name="thumbPath"]').inputValue();
    assert.match(thumbPath, /thumb-/, "the crop produced a thumbnail file");

    await page.click('[data-testid="save-product"]');
    await page.waitForURL(/\/en\/catalog(\?|$)/, { timeout: 30_000 });
    // The landing page says so out loud — the signal that stops people
    // saving the same product twice.
    await page
      .locator('[data-testid="toast"]', { hasText: "Product saved" })
      .waitFor({ timeout: 10_000 });

    // ── 4. The product is really in the catalog ──────────────────────────
    // Both the phone and desktop layouts render the row; assert on whichever
    // one this viewport actually shows.
    await page
      .getByText(STUB.name)
      .filter({ visible: true })
      .first()
      .waitFor({ timeout: 15_000 })
      .catch((cause) => assert.fail(`product row visible in catalog — at ${page.url()}: ${cause}`));

    // Give this captured product a known supplier before the order is made.
    const account = (await sql.query("SELECT company_id FROM users WHERE email=$1", [EMAIL])).rows[0];
    const product = (await sql.query("SELECT id FROM products WHERE company_id=$1 AND supplier_code=$2 ORDER BY id DESC LIMIT 1", [account.company_id, STUB.supplierCode])).rows[0];
    const duty = (await sql.query("SELECT import_duty_pct_br, import_duty_pct_py FROM products WHERE id=$1", [product.id])).rows[0];
    assert.equal(Number(duty.import_duty_pct_br), 20, "chosen estimate persisted");
    assert.equal(duty.import_duty_pct_py, null, "unchosen estimate stayed unknown");

    // A product registered before classification existed has no code; the
    // edit page reads its stored photos and fills the NCM alone.
    await sql.query("UPDATE products SET hs_code='' WHERE id=$1", [product.id]);
    await page.goto(`${BASE}/en/catalog/${product.id}/edit`);
    await page.getByTestId("export-disclosure").click();
    assert.equal(await page.locator("#hsCode").inputValue(), "", "legacy product starts without a code");
    await page.getByTestId("suggest-ncm").click();
    await page.waitForFunction((code) => document.querySelector("#hsCode")?.value === code, STUB.hsCode, { timeout: 15_000 });
    // Not saved here: the rest of the run works from the stored product.
    await sql.query("UPDATE products SET hs_code=$2 WHERE id=$1", [product.id, STUB.hsCode]);
    const supplierA = (await sql.query("INSERT INTO contacts (company_id,type,company_name,company_name_zh) VALUES ($1,'supplier','Original Factory','原始工厂') RETURNING id", [account.company_id])).rows[0].id;
    const supplierB = (await sql.query("INSERT INTO contacts (company_id,type,company_name,company_name_zh) VALUES ($1,'supplier','Replacement Factory','替代工厂') RETURNING id", [account.company_id])).rows[0].id;
    // As the product form does: the quote names the supplier, the product row caches it.
    await sql.query("UPDATE product_suppliers SET supplier_id=$1 WHERE product_id=$2", [supplierA, product.id]);
    await sql.query("UPDATE products SET supplier_id=$1 WHERE id=$2", [supplierA, product.id]);

    // ── 5. Build an order: new client, pick the product ──────────────────
    await page.goto(`${BASE}/en/orders/new`);
    await page.getByRole("button", { name: "+ New client" }).click();
    await page.fill('input[name="companyName"]', "Golden Path Client");
    await page
      .locator('div[role="dialog"] button[type="submit"]')
      .click();
    await page
      .locator('div[role="dialog"]')
      .waitFor({ state: "hidden", timeout: 15_000 });

    await page.click('[data-testid="open-picker"]');
    await page.getByText(STUB.name).filter({ visible: true }).first().click();
    await page.click('[data-testid="picker-add"]');

    // Added at its minimum full-carton quantity = MOQ 24 at 24/ctn.
    const line = page.locator('[data-testid^="line-"]', { hasText: STUB.name });
    await line.waitFor();
    assert.equal(
      await line.locator('[data-testid^="qty-"] span span').first().textContent(),
      String(STUB.moq),
      "line added at MOQ",
    );

    await page.getByRole("button", { name: "Save as Draft" }).click();
    await page.waitForURL(/\/en\/orders\/\d+/, { timeout: 30_000 });
    const orderId = Number(page.url().match(/orders\/(\d+)/)[1]);

    // ── 6. The spreadsheet is a packing list: boxes, never money ─────────
    const packing = await exportedSheet(context, orderId);
    assert.match(packing.text, /Packing list/, "sheet is titled as a packing list");
    assert.doesNotMatch(packing.text, /Price quote|Proforma invoice/i);
    assert.doesNotMatch(packing.text, /Bill to/i, "no consignee while negotiating");
    assert.doesNotMatch(packing.text, /Bank details/i, "no bank details on a packing list");
    assert.match(packing.text, new RegExp(STUB.supplierCode), "factory code on the line");
    assert.match(packing.text, /CBM\/ctn/, "volume per carton column");
    assert.match(packing.text, /\bNCM\b/, "NCM column");
    assert.match(packing.text, /4202\.22\.00/, "the product's NCM in the customs format");
    assert.ok(packing.sheet.getImages().length >= 1, "line thumbnail embedded");
    // 24 pcs × $13.08 = 313.92 — the money stays off this file.
    const subtotal = (STUB.moq * STUB.price).toFixed(2);
    assert.doesNotMatch(packing.text.replace(/[,\s]/g, ""), new RegExp(subtotal.replace(".", "\\.")));

    // The customs pack is for an export, not a negotiation.
    assert.equal(await page.getByTestId("export-customs").count(), 0, "no customs pack on a draft");
    const draftCustoms = await context.request.get(`${BASE}/api/orders/${orderId}/export?format=xlsx&doc=customs&locale=en`);
    assert.equal(draftCustoms.status(), 409, "a draft has no customs pack");

    // ── 7. Confirming turns the same order into a proforma invoice ───────
    await page.getByRole("button", { name: "Confirm Order" }).click();
    await page.getByText("Confirmed").first().waitFor({ timeout: 15_000 });

    const confirmedList = await exportedSheet(context, orderId);
    assert.match(confirmedList.text, /Packing list/, "confirmed export is still a packing list");
    assert.match(confirmedList.text, /Golden Path Client/, "the consignee appears once the client is fixed");
    // The same list as a PDF, for the forwarder who prints.
    const packingPdf = await context.request.get(`${BASE}/api/orders/${orderId}/export?format=pdf&doc=packing&locale=en`);
    assert.equal(packingPdf.status(), 200, "packing list PDF answered");
    assert.equal(packingPdf.headers()["content-type"], "application/pdf");
    assert.match(packingPdf.headers()["content-disposition"] ?? "", /Packing/, "named as the packing list");

    // The shipment facts go in the dossier; the customs pack carries them.
    await page.getByTestId("export-customs").waitFor();
    await openOrderSection(page, "dossier-card");
    await page.getByTestId("customs-regime").click();
    await page.getByTestId("customs-regime-0110").click();
    await page.locator("#portOfLoading").fill("Ningbo, CN");
    await page.locator("#portOfDestination").fill("Montevideo, UY");
    await page.getByTestId("destinationCountry").click();
    await page.getByRole("option", { name: "Paraguay", exact: true }).click();
    await page.locator("#goodsOrigin").fill("浙江省义乌市");
    await page.getByTestId("dossier-save").click();
    await page.getByTestId("dossier-save-msg").filter({ hasText: "Saved." }).waitFor({ timeout: 15_000 });
    const customs = await context.request.get(`${BASE}/api/orders/${orderId}/export?format=xlsx&doc=customs&locale=en`);
    assert.equal(customs.status(), 200, "customs pack answered");
    assert.match(customs.headers()["content-disposition"] ?? "", /customs-pack/, "named as the customs pack");
    const customsBook = new ExcelJS.Workbook();
    await customsBook.xlsx.load(await customs.body());
    assert.deepEqual(customsBook.worksheets.map((w) => w.name), ["出货清单", "inv", "pck", "合同", "报关单", "委托书"]);
    const declaration = customsBook.getWorksheet("报关单");
    assert.equal(declaration.getCell("B22").value, STUB.cnHsCode, "China's code proposed from the photo");
    assert.equal(declaration.getCell("D22").value, STUB.nameZh, "the Chinese name on the declaration");
    assert.equal(declaration.getCell("K22").value, "巴拉圭", "country of destination in Chinese");
    const declText = [];
    declaration.eachRow((row) => row.eachCell((c) => declText.push(String(c.value ?? ""))));
    for (const fact of ["Ningbo, CN", "Montevideo, UY", "浙江省义乌市", "申报要素：手提包"]) {
      assert.ok(declText.join(" | ").includes(fact), `declaration carries ${fact}`);
    }

    // Supplier provenance survives live reassignment, rename, ordinary edits
    // and even deletion. Only an exact, approved refresh can change it.
    const supplierSnapshot = async () => (await sql.query(
      "SELECT supplier_id_snapshot, supplier_name_en_snapshot, supplier_name_zh_snapshot FROM order_items WHERE order_id=$1", [orderId],
    )).rows[0];
    const original = { supplier_id_snapshot: supplierA, supplier_name_en_snapshot: "Original Factory", supplier_name_zh_snapshot: "原始工厂" };
    assert.deepEqual(await supplierSnapshot(), original, "supplier captured at order creation");
    await sql.query("UPDATE contacts SET company_name='Renamed Factory', active=false WHERE id=$1", [supplierA]);
    // As the product form does: the quote names the supplier, the product row caches it.
    await sql.query("UPDATE product_suppliers SET supplier_id=$1 WHERE product_id=$2", [supplierB, product.id]);
    await sql.query("UPDATE products SET supplier_id=$1 WHERE id=$2", [supplierB, product.id]);
    await page.reload();
    assert.match(await page.getByTestId(`supplier-group-${supplierA}`).filter({ visible: true }).innerText(), /Original Factory/i);
    await page.goto(`${BASE}/en/orders/${orderId}/edit`);
    await page.getByTestId("save-changes").click();
    await page.waitForURL(new RegExp(`/en/orders/${orderId}$`));
    assert.deepEqual(await supplierSnapshot(), original, "ordinary save preserves provenance");
    await sql.query("DELETE FROM contacts WHERE id=$1", [supplierA]);
    await page.reload();
    assert.match(await page.getByTestId(`supplier-group-${supplierA}`).filter({ visible: true }).innerText(), /Original Factory/i);
    await page.goto(`${BASE}/zh/orders/${orderId}`);
    assert.match(await page.getByTestId(`supplier-group-${supplierA}`).filter({ visible: true }).innerText(), /原始工厂/);
    await page.goto(`${BASE}/en/orders/${orderId}`);
    await page.getByTestId("catalog-refresh").click();
    const refreshDialog = page.getByTestId("catalog-refresh-dialog");
    await refreshDialog.waitFor();
    assert.match(await refreshDialog.innerText(), /Original Factory/i);
    assert.match(await refreshDialog.innerText(), /Replacement Factory/);
    await sql.query("UPDATE contacts SET company_name='Updated Replacement' WHERE id=$1", [supplierB]);
    await page.getByTestId("catalog-refresh-apply").click();
    await refreshDialog.waitFor({ state: "hidden" });
    assert.deepEqual(await supplierSnapshot(), original, "a stale preview cannot approve a different supplier");
    await page.getByTestId("catalog-refresh").click();
    await refreshDialog.waitFor();
    assert.match(await refreshDialog.innerText(), /Updated Replacement/);
    await page.getByTestId("catalog-refresh-apply").click();
    await refreshDialog.waitFor({ state: "hidden" });
    await page.getByTestId(`supplier-group-${supplierB}`).filter({ visible: true }).waitFor();
    assert.equal((await supplierSnapshot()).supplier_name_en_snapshot, "Updated Replacement");
    const events = (await sql.query("SELECT payload FROM order_events WHERE order_id=$1 AND kind='refreshed' ORDER BY id DESC LIMIT 1", [orderId])).rows;
    assert.equal(JSON.parse(events[0].payload).changes.find((c) => c.code === "line_supplier").to, `Updated Replacement / 替代工厂 · #${supplierB}`);

    // Pre-migration rows have no reliable supplier evidence. Never backfill
    // from a live catalog relationship at read time.
    await sql.query("UPDATE order_items SET supplier_id_snapshot=NULL, supplier_name_en_snapshot='', supplier_name_zh_snapshot='' WHERE order_id=$1", [orderId]);
    await page.reload();
    await page.getByTestId("supplier-group-none").filter({ visible: true }).waitFor();

    // The accountant pack for the current month: structure, not contents —
    // a 200, a ZIP magic number, and a period-stamped filename prove the
    // route, auth chain and archive assembly end to end.
    const month = new Date().toISOString().slice(0, 7);
    const pack = await context.request.get(
      `${BASE}/api/export/accountant-pack?from=${month}&to=${month}`,
    );
    assert.equal(pack.status(), 200, "accountant pack streams for an admin");
    assert.match(pack.headers()["content-type"] ?? "", /application\/zip/);
    assert.match(pack.headers()["content-disposition"] ?? "", new RegExp(month));
    const packBody = await pack.body();
    assert.ok(packBody.length > 1000, "pack has substance");
    assert.equal(packBody.slice(0, 2).toString("latin1"), "PK", "pack is a real zip");

    await context.close();
  } finally {
    await sql.end();
    await browser.close();
  }
});

/**
 * The lifecycle gate at the API boundary. Pages redirect a pending or
 * suspended company to its status screen; these probes prove the route
 * handlers refuse too — otherwise approval and freeze would be promises only
 * the UI keeps: an unapproved signup could feed captures (and AI reads)
 * through /api/drafts, a frozen company could keep exporting documents. The
 * one deliberate opening: a suspended admin keeps the full backup — a freeze
 * is a pause, never a hostage situation.
 */
test("pending and suspended companies are refused at the API boundary", async () => {
  const sql = new pg.Client({
    connectionString:
      process.env.DATABASE_ADMIN_URL ??
      "postgres://mbarete:mbarete@localhost:5432/mbarete_test",
  });
  await sql.connect();
  const {
    rows: [account],
  } = await sql.query("SELECT company_id FROM users WHERE email = $1", [EMAIL]);
  assert.ok(account, `seeded account ${EMAIL} exists`);
  const setStatus = (status) =>
    sql.query("UPDATE companies SET status = $1 WHERE id = $2", [status, account.company_id]);

  const browser = await launch();
  try {
    // Sign in while the company is still active; the session cookie stays
    // valid across the flips below, exactly like a real approval or freeze
    // landing on an already-signed-in phone.
    const { context } = await signedIn(browser);

    const expectRefused = async (label) => {
      const draft = await context.request.post(`${BASE}/api/drafts`, {
        multipart: { clientId: "gate-probe", capturedAt: "", kind: "product", fields: "{}" },
      });
      assert.equal(draft.status(), 403, `${label}: capture refused`);
      const upload = await context.request.post(`${BASE}/api/uploads`, {
        multipart: { probe: "1" },
      });
      assert.equal(upload.status(), 403, `${label}: upload refused`);
      const exported = await context.request.get(
        `${BASE}/api/orders/999999/export?format=xlsx&locale=en`,
      );
      assert.equal(exported.status(), 403, `${label}: order export refused`);
      const month = new Date().toISOString().slice(0, 7);
      const pack = await context.request.get(
        `${BASE}/api/export/accountant-pack?from=${month}&to=${month}`,
      );
      assert.equal(pack.status(), 403, `${label}: accountant pack refused`);
    };

    await setStatus("pending");
    await expectRefused("pending");

    await setStatus("suspended");
    await expectRefused("suspended");
    // The promised way out stays open: a suspended admin can still take
    // everything with them.
    const backup = await context.request.get(`${BASE}/api/export/backup`);
    assert.equal(backup.status(), 200, "suspended: the full backup still streams");
    assert.match(backup.headers()["content-type"] ?? "", /zip/);

    await setStatus("active");
    // The same bogus-order probe now answers a plain 404 — the 403s above
    // were the lifecycle gate, not something else in the chain.
    const lifted = await context.request.get(
      `${BASE}/api/orders/999999/export?format=xlsx&locale=en`,
    );
    assert.equal(lifted.status(), 404, "active again: exports answer normally");

    await context.close();
  } finally {
    // Whatever happened above, the seeded company goes back to active — the
    // backup drill that runs after this suite depends on it.
    await sql.query("UPDATE companies SET status = 'active' WHERE id = $1", [
      account?.company_id,
    ]).catch(() => {});
    await sql.end().catch(() => {});
    await browser.close();
  }
});

test("an AI category proposal is review-only", async () => {
  const browser = await launch();
  const sql = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await sql.connect();
  try {
    const { context, page } = await signedIn(browser);
    const account = await sql.query("SELECT company_id FROM users WHERE email = $1", [EMAIL]);
    const companyId = account.rows[0].company_id;
    const categoryCount = async () => Number(
      (await sql.query("SELECT count(*) FROM categories WHERE company_id = $1", [companyId])).rows[0].count,
    );
    const before = await categoryCount();

    await page.goto(`${BASE}/en/catalog/new`);
    await page.locator('input[accept="image/*"][multiple]').setInputFiles({
      name: "booth.png",
      mimeType: "image/png",
      buffer: PHOTO,
    });
    await page.waitForFunction(
      (name) => document.querySelector('input[name="nameEn"]')?.value === name,
      STUB.name,
      { timeout: 15_000 },
    );

    assert.equal(await categoryCount(), before, "the photo read must not insert a category");
    await context.close();
  } finally {
    await sql.end();
    await browser.close();
  }
});
