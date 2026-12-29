import assert from "node:assert/strict";
import test from "node:test";
import { access, unlink } from "node:fs/promises";
import path from "node:path";
import { chromium, request } from "playwright";
import pg from "pg";
import { openOrderSection } from "./order-section.mjs";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const EMAIL = process.env.UI_TEST_EMAIL ?? "admin@example.com";
const PASSWORD = process.env.UI_TEST_PASSWORD ?? "change-me";
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n");

test("Kimi files clear matches and assigns uncertain documents without another upload", async () => {
  const browser = await chromium.launch();
  const anonymous = await request.newContext();
  const sql = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await sql.connect();
  let orderId, clientId, account;
  try {
    account = (await sql.query("SELECT id, company_id FROM users WHERE email=$1", [EMAIL])).rows[0];
    const stamp = `dossier-sort-${Date.now()}`;
    clientId = (await sql.query("INSERT INTO contacts(company_id,type,company_name) VALUES ($1,'client',$2) RETURNING id", [account.company_id, stamp])).rows[0].id;
    orderId = (await sql.query("INSERT INTO orders(company_id,order_number,client_id,created_by) VALUES ($1,$2,$3,$4) RETURNING id", [account.company_id, stamp, clientId, account.id])).rows[0].id;
    const endpoint = `${BASE}/api/orders/${orderId}/dossier-sort`;
    assert.equal((await anonymous.post(endpoint)).status(), 401);

    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${BASE}/en/login`);
    await page.fill('input[name="email"]', EMAIL);
    await page.fill('input[name="password"]', PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL(/catalog/, { timeout: 30_000 });
    await page.goto(`${BASE}/en/orders/${orderId}`);
    await openOrderSection(page, "dossier-card");
    await page.getByTestId("dossier-ai-sort").waitFor();

    await page.getByTestId("dossier-ai-files").setInputFiles([
      { name: "customs.pdf", mimeType: "application/pdf", buffer: PDF },
      { name: "invoice.pdf", mimeType: "application/pdf", buffer: PDF },
      { name: "unknown.pdf", mimeType: "application/pdf", buffer: PDF },
    ]);
    const answered = page.waitForResponse((response) => response.url() === endpoint && response.request().method() === "POST");
    await page.getByTestId("dossier-ai-submit").click();
    assert.equal((await answered).status(), 200);

    await page.getByTestId("dossier-item-1").getByRole("link", { name: "customs.pdf" }).waitFor();
    await page.getByTestId("dossier-item-6").getByRole("link", { name: "invoice.pdf" }).waitFor();
    assert.equal(await page.getByTestId("dossier-ai-files").evaluate((input) => input.files.length), 0);

    const pending = (await sql.query(
      "SELECT id,path,kind,ai_review FROM order_documents WHERE order_id=$1 AND ai_review IS NOT NULL",
      [orderId],
    )).rows[0];
    assert.ok(pending, "the uncertain file is retained for human review");
    assert.equal(pending.kind, "other");
    const metadata = JSON.parse(pending.ai_review);
    assert.deepEqual(metadata.suggestions, ["packing_list", "export_contract"]);
    const review = page.getByTestId(`dossier-review-${pending.id}`);
    await review.waitFor();
    assert.match(await review.innerText(), /Probably a packing list or an export contract/);
    assert.equal(await page.getByTestId("dossier-item-7").getByRole("link", { name: "unknown.pdf" }).count(), 0, "pending files do not tick the dossier item");
    assert.equal((await anonymous.patch(`${BASE}/api/orders/${orderId}/dossier-document`, {
      data: { documentId: pending.id, kind: "packing_list", fapiaoType: null },
    })).status(), 401, "assignment requires authentication");

    const documents = await sql.query(
      "SELECT kind, fapiao_type FROM order_documents WHERE order_id=$1 AND ai_review IS NULL ORDER BY kind",
      [orderId],
    );
    assert.deepEqual(documents.rows, [
      { kind: "customs_declaration", fapiao_type: null },
      { kind: "supplier_invoice", fapiao_type: "special_3" },
    ]);
    const history = await sql.query(
      "SELECT payload FROM order_events WHERE order_id=$1 AND kind='document_added' ORDER BY id",
      [orderId],
    );
    assert.equal(history.rowCount, 2);
    assert.ok(history.rows.every((row) => JSON.parse(row.payload).source === "ai"));

    await page.reload();
    await openOrderSection(page, "dossier-card");
    await review.waitFor();
    await review.getByTestId(`dossier-review-suggestion-${pending.id}-packing_list`).click();
    assert.equal(await review.getByTestId(`dossier-review-kind-${pending.id}`).inputValue(), "packing_list");
    const assignedResponse = page.waitForResponse((response) =>
      response.url() === `${BASE}/api/orders/${orderId}/dossier-document` && response.request().method() === "PATCH");
    await review.getByTestId(`dossier-review-submit-${pending.id}`).click();
    assert.equal((await assignedResponse).status(), 200);
    await page.getByTestId("dossier-item-7").getByRole("link", { name: "unknown.pdf" }).waitFor();
    assert.equal(await review.count(), 0);

    const assigned = (await sql.query(
      "SELECT kind,path,ai_review,fapiao_type FROM order_documents WHERE id=$1",
      [pending.id],
    )).rows[0];
    assert.deepEqual(assigned, { kind: "packing_list", path: pending.path, ai_review: null, fapiao_type: null }, "assignment reuses the original stored file");
    assert.equal((await context.request.patch(`${BASE}/api/orders/${orderId}/dossier-document`, {
      data: { documentId: pending.id, kind: "export_contract", fapiaoType: null },
    })).status(), 404, "an already-filed document cannot be assigned twice");
    const afterAssignment = await sql.query(
      "SELECT payload FROM order_events WHERE order_id=$1 AND kind='document_added' ORDER BY id",
      [orderId],
    );
    assert.deepEqual(afterAssignment.rows.map((row) => JSON.parse(row.payload).source), ["ai", "ai", "ai_review"]);

    await page.getByTestId("dossier-ai-files").setInputFiles({ name: "ambiguous.pdf", mimeType: "application/pdf", buffer: PDF });
    const invoiceRead = page.waitForResponse((response) => response.url() === endpoint && response.request().method() === "POST");
    await page.getByTestId("dossier-ai-submit").click();
    assert.equal((await invoiceRead).status(), 200);
    const invoicePending = (await sql.query(
      "SELECT id,path FROM order_documents WHERE order_id=$1 AND original_name='ambiguous.pdf' AND ai_review IS NOT NULL",
      [orderId],
    )).rows[0];
    const invoiceReview = page.getByTestId(`dossier-review-${invoicePending.id}`);
    await invoiceReview.getByTestId(`dossier-review-kind-${invoicePending.id}`).selectOption("supplier_invoice");
    await invoiceReview.getByTestId(`dossier-review-fapiao-${invoicePending.id}`).selectOption("special_3");
    const invoiceAssigned = page.waitForResponse((response) =>
      response.url() === `${BASE}/api/orders/${orderId}/dossier-document` && response.request().method() === "PATCH");
    await invoiceReview.getByTestId(`dossier-review-submit-${invoicePending.id}`).click();
    assert.equal((await invoiceAssigned).status(), 200);
    await page.getByTestId("dossier-item-6").getByRole("link", { name: "ambiguous.pdf" }).waitFor();
    assert.deepEqual((await sql.query("SELECT kind,path,fapiao_type,ai_review FROM order_documents WHERE id=$1", [invoicePending.id])).rows[0], {
      kind: "supplier_invoice", path: invoicePending.path, fapiao_type: "special_3", ai_review: null,
    });

    await page.getByTestId("dossier-ai-files").setInputFiles({ name: "discard.pdf", mimeType: "application/pdf", buffer: PDF });
    const discardRead = page.waitForResponse((response) => response.url() === endpoint && response.request().method() === "POST");
    await page.getByTestId("dossier-ai-submit").click();
    assert.equal((await discardRead).status(), 200);
    const discard = (await sql.query(
      "SELECT id,path FROM order_documents WHERE order_id=$1 AND original_name='discard.pdf' AND ai_review IS NOT NULL",
      [orderId],
    )).rows[0];
    const discardReview = page.getByTestId(`dossier-review-${discard.id}`);
    await discardReview.waitFor();
    const removal = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes(`/en/orders/${orderId}`));
    await discardReview.getByTestId(`dossier-review-remove-${discard.id}`).click();
    assert.equal((await removal).status(), 200);
    await discardReview.waitFor({ state: "detached" });
    assert.equal((await sql.query("SELECT count(*)::int AS count FROM order_documents WHERE id=$1", [discard.id])).rows[0].count, 0);
    await assert.rejects(access(path.join(process.env.UPLOADS_DIR ?? "uploads", discard.path.slice("/uploads/".length))), "discarding also removes the stored file");
    await context.close();
  } finally {
    if (orderId) {
      const files = (await sql.query("SELECT path FROM order_documents WHERE order_id=$1", [orderId])).rows;
      for (const file of files) await unlink(path.join(process.env.UPLOADS_DIR ?? "uploads", file.path.slice("/uploads/".length))).catch(() => {});
      await sql.query("DELETE FROM order_documents WHERE order_id=$1", [orderId]);
      await sql.query("DELETE FROM order_events WHERE order_id=$1", [orderId]);
      await sql.query("DELETE FROM orders WHERE id=$1", [orderId]);
    }
    if (clientId) await sql.query("DELETE FROM contacts WHERE id=$1", [clientId]);
    await anonymous.dispose();
    await browser.close();
    await sql.end();
  }
});
