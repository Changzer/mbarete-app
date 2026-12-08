/** Goods origin from suppliers, shipping marks and carton labels, against the real app and a disposable database. */
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import ExcelJS from "exceljs";
import pg from "pg";
import { openOrderSection } from "./order-section.mjs";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const EMAIL = process.env.UI_TEST_EMAIL ?? "admin@example.com";
const PASSWORD = process.env.UI_TEST_PASSWORD ?? "change-me";
const executablePath = process.env.CHROMIUM_PATH ?? (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);
const SHOTS = "artifacts/customs";

test("each line declares its supplier's place, the marks print everywhere, one label per carton", { timeout: 180_000 }, async () => {
  assert.ok(process.env.DATABASE_ADMIN_URL, "explicit disposable test database required");
  const sql = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await sql.connect();
  const q = async (text, values) => (await sql.query(text, values)).rows;
  const browser = await chromium.launch(executablePath ? { executablePath } : {});
  const created = { orders: [], products: [], contacts: [], categories: [], profile: null, companyId: 0 };
  const errors = [];
  try {
    await mkdir(SHOTS, { recursive: true });
    const [admin] = await q("SELECT id, company_id FROM users WHERE email=$1", [EMAIL]);
    const company = admin.company_id;
    created.companyId = company;
    const stamp = `cd-${Date.now()}`;
    const clientAddress = "Av. Central 123, Asunción";
    [created.profile] = await q("SELECT company_name,address_lines,phone,email,website,tax_id FROM company_profile WHERE company_id=$1", [company]);
    await q(
      `INSERT INTO company_profile(company_id,company_name,address_lines,phone,email,website,tax_id)
       VALUES ($1,'Mbarete Export','Yiwu HQ\nRoom 1452','+86 195 0000 0000','export@mbarete.example','https://mbarete.example','91330782MBARETE001')
       ON CONFLICT(company_id) DO UPDATE SET company_name=EXCLUDED.company_name,address_lines=EXCLUDED.address_lines,phone=EXCLUDED.phone,email=EXCLUDED.email,website=EXCLUDED.website,tax_id=EXCLUDED.tax_id`,
      [company],
    );

    const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, acceptDownloads: true });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${BASE}/en/login`);
    await page.fill('input[name="email"]', EMAIL);
    await page.fill('input[name="password"]', PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL(/catalog/);

    // Two suppliers through the form: one in Shenzhen, one known only by its Yiwu booth.
    const addSupplier = async (name, fill) => {
      await page.goto(`${BASE}/en/contacts`);
      await page.getByRole("button", { name: "Add Supplier" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.locator("#companyName").fill(name);
      await fill(dialog);
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      let row;
      for (let i = 0; i < 40 && !row; i++) {
        [row] = await q("SELECT id, province, city FROM contacts WHERE company_id=$1 AND company_name=$2", [company, name]);
        if (!row) await page.waitForTimeout(250);
      }
      assert.ok(row, `${name} saved`);
      created.contacts.push(row.id);
      return row;
    };
    const weixu = await addSupplier(`Wei Xu Electronics ${stamp}`, async (dialog) => {
      await dialog.getByTestId("contact-province").selectOption("广东省");
      await dialog.getByTestId("contact-city").fill("深圳市");
      await dialog.screenshot({ path: `${SHOTS}/supplier-form.png` });
    });
    assert.deepEqual([weixu.province, weixu.city], ["广东省", "深圳市"]);
    const angel = await addSupplier(`Angel Packing ${stamp}`, async (dialog) => {
      await dialog.locator("#boothLocation").fill("No.4642, Yiwu International Trade City (义乌国际商贸城一区2楼C区9街4642店)");
    });
    assert.deepEqual([angel.province, angel.city], ["浙江省", "义乌市"], "a Yiwu booth with no place given is Yiwu");

    // A confirmed order: four cartons of bottles from Yiwu, two of cameras from Shenzhen.
    const [cat] = await q("INSERT INTO categories(company_id,name_en,name_zh) VALUES ($1,$2,'报关') RETURNING id", [company, stamp]);
    created.categories.push(cat.id);
    const [client] = await q(
      "INSERT INTO contacts(company_id,type,company_name,booth_location,contact_person,phone,email,whatsapp,wechat,tax_id) VALUES ($1,'client',$2,$3,'María López','+595 21 555 010','compras@jota.example','+595 981 555 010','jota-trading','80012345-6') RETURNING id",
      [company, `Client ${stamp}`, clientAddress],
    );
    created.contacts.push(client.id);
    const product = async (en, zh, code) => {
      const [row] = await q(
        "INSERT INTO products(company_id,sku,name_en,name_zh,category_id,price,currency,moq,qty_per_box,cn_hs_code,declaration_elements) VALUES ($1,$2,$3,$4,$5,1,'CNY',1,1,$6,'无品牌') RETURNING id",
        [company, `${stamp}-${created.products.length}`, en, zh, cat.id, code],
      );
      created.products.push(row.id);
      return row.id;
    };
    const bottle = await product("50ml Foam Pump Bottle", "50毫升泡沫泵瓶", "3923300000");
    const camera = await product("Mini Thumb Digital Camera", "迷你数码相机", "8525890000");
    const [order] = await q(
      "INSERT INTO orders(company_id,order_number,client_id,status,customs_regime,rates_snapshot,created_by) VALUES ($1,$2,$3,'confirmed','0110','{\"USD\":1,\"CNY\":0.14}',$4) RETURNING id",
      [company, stamp, client.id, admin.id],
    );
    created.orders.push(order.id);
    const line = (productId, en, zh, qty, perCarton, cartons, sell, supplier) =>
      q(
        `INSERT INTO order_items(company_id,order_id,product_id,quantity,unit_price_snapshot,sell_price_snapshot,currency_snapshot,moq_snapshot,line_total,line_cbm,line_weight_kg,cartons_snapshot,sku_snapshot,name_en_snapshot,name_zh_snapshot,qty_per_box_snapshot,carton_cbm_snapshot,carton_weight_snapshot,sell_currency_snapshot,supplier_id_snapshot,supplier_name_en_snapshot)
         VALUES ($1,$2,$3,$4,1,$5,'CNY',1,$12,0.1,10,$6,'',$7,$8,$9,0.05,5,'USD',$10,$11)`,
        [company, order.id, productId, qty, sell, cartons, en, zh, perCarton, supplier.id, supplier.name, qty],
      );
    await line(bottle, "50ml Foam Pump Bottle", "50毫升泡沫泵瓶", 1995, 600, 4, 0.8, { id: angel.id, name: `Angel Packing ${stamp}` });
    await line(camera, "Mini Thumb Digital Camera", "迷你数码相机", 400, 200, 2, 1, { id: weixu.id, name: `Wei Xu Electronics ${stamp}` });

    // The dossier says where the declaration's origin comes from; the marks are typed once.
    await page.goto(`${BASE}/en/orders/${order.id}`);
    const dossier = page.getByTestId("dossier-card");
    await dossier.waitFor();
    assert.equal(await page.getByTestId("dossier-card-toggle").getAttribute("aria-expanded"), "false");
    await openOrderSection(page, "dossier-card");
    assert.equal(await page.getByTestId("dossier-card-toggle").getAttribute("aria-expanded"), "true");
    assert.match(await dossier.innerText(), /From the suppliers: 浙江省义乌市\.[\s\S]*Lines from elsewhere declare their own: 广东省深圳市\./);
    await page.getByTestId("destinationCountry").click();
    await page.getByRole("option", { name: "Paraguay", exact: true }).click();
    await page.getByTestId("dossier-save").click();
    await page.getByTestId("dossier-save-msg").waitFor();
    await dossier.screenshot({ path: `${SHOTS}/dossier.png` });

    // The labels card: the title lines (the marks), where the goods are
    // delivered in China, and the final destination — the client until said otherwise.
    const labelsCard = page.getByTestId("labels-card");
    await openOrderSection(page, "labels-card");
    await page.waitForFunction(() => document.querySelector('[data-testid="labelConsignee"]')?.value.endsWith("PARAGUAY"));
    assert.equal(await page.getByTestId("labelConsignee").inputValue(), `Client ${stamp}\n${clientAddress}\nPARAGUAY`);
    await page.getByTestId("shippingMarks").fill("BLG-88\nPARAGUAY");
    const labelsToggle = page.getByTestId("labels-card-toggle");
    await labelsToggle.click();
    assert.equal(await labelsToggle.getAttribute("aria-expanded"), "false");
    assert.equal(await page.getByTestId("labelWarehouse").isVisible(), false);
    await labelsToggle.click();
    assert.equal(await page.getByTestId("shippingMarks").inputValue(), "BLG-88\nPARAGUAY", "folding a section keeps unsaved input");
    await page.getByTestId("labelWarehouse").fill("Yiwu Hengli Logistics\nNo. 88 Chouzhou Rd, Yiwu\n入仓号 YW-2231");
    await page.getByTestId("labels-save").click();
    await labelsCard.getByTestId("labels-message").waitFor();
    assert.deepEqual((await q("SELECT shipping_marks, label_warehouse, label_consignee, label_customs_stamp FROM orders WHERE id=$1", [order.id]))[0], {
      shipping_marks: "BLG-88\nPARAGUAY",
      label_warehouse: "Yiwu Hengli Logistics\nNo. 88 Chouzhou Rd, Yiwu\n入仓号 YW-2231",
      // Left as the client's details, it keeps following the client.
      label_consignee: "",
      label_customs_stamp: true,
    });
    await labelsCard.screenshot({ path: `${SHOTS}/labels-card.png` });

    // The pack: the header names the main origin, each line its own, the marks replace N/M.
    const pack = await context.request.get(`${BASE}/api/orders/${order.id}/export?format=xlsx&doc=customs&locale=en`);
    assert.equal(pack.status(), 200);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await pack.body());
    assert.deepEqual(book.worksheets.map((w) => w.name), ["出货清单", "inv", "pck", "合同", "报关单", "委托书"]);
    const decl = book.getWorksheet("报关单");
    assert.equal(decl.getCell("O11").value, "浙江省义乌市");
    assert.equal(decl.getCell("F13").value, "FOB", "blank company terms default to FOB");
    const invoice = book.getWorksheet("inv");
    assert.equal(invoice.getCell("A4").value, "TEL: +86 195 0000 0000 · EMAIL: export@mbarete.example · WEB: https://mbarete.example · TAX ID: 91330782MBARETE001");
    const consignee = String(invoice.getCell("B7").value);
    for (const fact of [`Client ${stamp}`, clientAddress, "María López", "+595 21 555 010", "compras@jota.example", "+595 981 555 010", "80012345-6"]) {
      assert.ok(consignee.includes(fact), `invoice consignee includes ${fact}`);
    }
    assert.ok(!consignee.includes("WeChat"), "WeChat is not printed in the customs pack");
    assert.match(String(book.getWorksheet("合同").getCell("A3").value), /Yiwu HQ Room 1452 · TEL: \+86 195 0000 0000 · EMAIL: export@mbarete\.example/);
    const origins = {};
    for (const r of [22, 23]) origins[decl.getCell(`D${r}`).value] = decl.getCell(`H${r}`).value;
    assert.deepEqual(origins, { "50毫升泡沫泵瓶": "浙江省义乌市", "迷你数码相机": "广东省深圳市" });
    assert.equal(decl.getCell("A19").value, "BLG-88  PARAGUAY");
    assert.equal(book.getWorksheet("inv").getCell("A19").value, "BLG-88");
    const attorney = [];
    book.getWorksheet("委托书").eachRow((row) => row.eachCell((c) => attorney.push(String(c.value ?? ""))));
    assert.ok(attorney.join(" ").includes("代理报关委托书") && attorney.join(" ").includes("浙江省义乌市"));

    // The factory packed the bottles 400 to a carton, not the quoted 600:
    // five boxes, not four. Corrected on the order, every document counts five.
    const packing = page.getByTestId("packing-card");
    await openOrderSection(page, "packing-card");
    assert.equal(await packing.getByTestId(`packing-state-${bottle}`).innerText(), "As quoted");
    await packing.getByTestId(`per-${bottle}`).fill("400");
    await packing.getByTestId(`kg-${bottle}`).fill("15,125");
    assert.equal(await packing.getByTestId(`packing-cartons-${bottle}`).innerText(), "5 cartons");
    await packing.getByTestId("packing-save").click();
    await packing.getByTestId("packing-message").waitFor();
    await page.waitForFunction((id) => document.querySelector(`[data-testid="packing-state-${id}"]`)?.textContent === "As packed", bottle);
    const [bottleLine] = await q(
      "SELECT qty_per_box_snapshot, cartons_snapshot, carton_weight_snapshot, line_weight_kg, line_total, quantity, packing_confirmed FROM order_items WHERE order_id=$1 AND product_id=$2",
      [order.id, bottle],
    );
    assert.deepEqual(bottleLine, {
      qty_per_box_snapshot: 400,
      cartons_snapshot: 5,
      carton_weight_snapshot: 15.125,
      line_weight_kg: (1995 / 400) * 15.125,
      line_total: "1995.00",
      quantity: 1995,
      packing_confirmed: true,
    }, "the money and quantity stay; the boxes are the factory's");
    await packing.screenshot({ path: `${SHOTS}/packing-card.png` });
    const packed = new ExcelJS.Workbook();
    await packed.xlsx.load(await (await context.request.get(`${BASE}/api/orders/${order.id}/export?format=xlsx&doc=customs&locale=en`)).body());
    assert.equal(packed.getWorksheet("报关单").getCell("F15").value, 7, "the declaration's 件数 counts the boxes as packed");

    // Carton labels: seven cartons now, two to a sheet.
    // The button downloads (headless Chrome names a navigated PDF "download", so the name is read off the response).
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("export-labels").click()]);
    const pdf = await (await download.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks));
    const labels = await context.request.get(`${BASE}/api/orders/${order.id}/export?format=pdf&doc=labels&locale=en`);
    assert.match(labels.headers()["content-disposition"] ?? "", /_carton-labels\.pdf"/);
    await writeFile(`${SHOTS}/labels.pdf`, pdf);
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    assert.equal((pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length, 4, "seven labels on four sheets");

    // Update from catalog brings the camera line to the catalog's packing,
    // but leaves the bottles as the factory packed them.
    await page.getByTestId("catalog-refresh").click();
    const refresh = page.getByTestId("catalog-refresh-dialog");
    await refresh.waitFor();
    await refresh.getByTestId("catalog-refresh-apply").click();
    await refresh.waitFor({ state: "hidden" });
    const after = Object.fromEntries(
      (await q("SELECT product_id, cartons_snapshot, qty_per_box_snapshot FROM order_items WHERE order_id=$1", [order.id])).map((r) => [r.product_id, r]),
    );
    assert.deepEqual([after[bottle].qty_per_box_snapshot, after[bottle].cartons_snapshot], [400, 5], "the factory's figures hold");
    assert.equal(after[camera].qty_per_box_snapshot, 1, "a quoted line follows the catalog");

    // The history says what happened, in words.
    await page.goto(`${BASE}/en/orders/${order.id}`);
    await openOrderSection(page, "section-changelog");
    assert.match(await page.locator("body").innerText(), /Set the packing as the factory packed it: 50ml Foam Pump Bottle: 600 → 400 pcs per carton, 4 → 5 cartons/);

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    try {
      if (created.profile) {
        await q(
          "UPDATE company_profile SET company_name=$2,address_lines=$3,phone=$4,email=$5,website=$6,tax_id=$7 WHERE company_id=$1",
          [created.companyId, created.profile.company_name, created.profile.address_lines, created.profile.phone, created.profile.email, created.profile.website, created.profile.tax_id],
        );
      } else {
        await q("DELETE FROM company_profile WHERE company_id=$1", [created.companyId]);
      }
      if (created.orders.length) await q("DELETE FROM orders WHERE id = ANY($1)", [created.orders]);
      if (created.products.length) await q("DELETE FROM product_suppliers WHERE product_id = ANY($1)", [created.products]);
      if (created.products.length) await q("DELETE FROM products WHERE id = ANY($1)", [created.products]);
      if (created.contacts.length) await q("DELETE FROM contact_images WHERE contact_id = ANY($1)", [created.contacts]);
      if (created.contacts.length) await q("DELETE FROM entity_events WHERE entity='contact' AND entity_id = ANY($1)", [created.contacts]);
      if (created.contacts.length) await q("DELETE FROM contacts WHERE id = ANY($1)", [created.contacts]);
      if (created.categories.length) await q("DELETE FROM categories WHERE id = ANY($1)", [created.categories]);
    } finally {
      await sql.end();
    }
  }
});
