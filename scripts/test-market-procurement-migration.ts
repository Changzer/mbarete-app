/** Upgrade 0046 → 0047 and fresh-install verification in disposable databases. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, copyFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

async function main() {
  assert.ok(process.env.DATABASE_ADMIN_URL, "explicit test database admin URL required");
  const admin = new Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  const baseUrl = new URL(process.env.DATABASE_ADMIN_URL);
  const temporary = await mkdtemp(path.join(os.tmpdir(), "market-procurement-"));
  const journal = JSON.parse(await readFile("drizzle/meta/_journal.json", "utf8"));
  const names = [`market_upgrade_${randomUUID().replaceAll("-", "")}`, `market_fresh_${randomUUID().replaceAll("-", "")}`];
  const targets = new Map<string, Client>();
  const created = new Set<string>();
  await admin.connect();
  try {
    for (const name of names) {
      await admin.query(`CREATE DATABASE "${name}"`);
      created.add(name);
      const url = new URL(baseUrl);
      url.pathname = `/${name}`;
      const target = new Client({ connectionString: url.href });
      targets.set(name, target);
      await target.connect();
    }
    const upTo = async (idx: number) => {
      const folder = path.join(temporary, `upto-${idx}`);
      const entries = journal.entries.filter((entry: { idx: number }) => entry.idx <= idx);
      await mkdir(path.join(folder, "meta"), { recursive: true });
      await writeFile(path.join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
      for (const entry of entries) await copyFile(`drizzle/${entry.tag}.sql`, path.join(folder, `${entry.tag}.sql`));
      return folder;
    };
    const base = async (target: Client, prefix: string) => {
      const company = (await target.query("INSERT INTO companies (name) VALUES ($1) RETURNING id", [prefix])).rows[0].id;
      const user = (await target.query("INSERT INTO users (company_id,email,password_hash,name) VALUES ($1,$2,'unused-test-hash','QA') RETURNING id", [company, `${prefix}@example.com`])).rows[0].id;
      const contact = (await target.query("INSERT INTO contacts (company_id,type,company_name) VALUES ($1,'client','QA Client') RETURNING id", [company])).rows[0].id;
      return { company, user, contact };
    };
    const insertOrder = async (target: Client, ids: { company: number; user: number; contact: number }, number: string) =>
      (await target.query(
        "INSERT INTO orders (company_id,order_number,client_id,created_by,tax_regime,customs_declaration_no,export_date) VALUES ($1,$2,$3,$4,'exempt','310120261234567890','2026-06-15') RETURNING id",
        [ids.company, number, ids.contact, ids.user],
      )).rows[0].id;

    const upgrade = targets.get(names[0])!;
    await migrate(drizzle(upgrade), { migrationsFolder: await upTo(46) });
    const ids = await base(upgrade, "market-upgrade");
    const existing = await insertOrder(upgrade, ids, "EXISTING-0110");
    const document = (await upgrade.query(
      "INSERT INTO order_documents (company_id,order_id,kind,fapiao_type,path,original_name) VALUES ($1,$2,'supplier_invoice','special','existing.pdf','existing.pdf') RETURNING id",
      [ids.company, existing],
    )).rows[0].id;

    await migrate(drizzle(upgrade), { migrationsFolder: await upTo(47) });
    const backfilled = (await upgrade.query(
      "SELECT customs_regime,tax_regime,customs_declaration_no,export_date::text AS export_date,market_transaction_no,market_agency_export FROM orders WHERE id=$1",
      [existing],
    )).rows[0];
    assert.deepEqual(backfilled, {
      customs_regime: "0110",
      tax_regime: "exempt",
      customs_declaration_no: "310120261234567890",
      export_date: "2026-06-15",
      market_transaction_no: null,
      market_agency_export: false,
    });
    assert.deepEqual((await upgrade.query("SELECT id,kind,fapiao_type,original_name FROM order_documents WHERE id=$1", [document])).rows[0], {
      id: document,
      kind: "supplier_invoice",
      fapiao_type: "special",
      original_name: "existing.pdf",
    });
    const newOrder = await insertOrder(upgrade, ids, "NEW-UNDECIDED");
    assert.equal((await upgrade.query("SELECT customs_regime FROM orders WHERE id=$1", [newOrder])).rows[0].customs_regime, "undecided");
    await assert.rejects(
      upgrade.query("UPDATE orders SET customs_regime='1039',tax_regime='rebate' WHERE id=$1", [existing]),
      /orders_market_regime_tax_check/,
    );
    await upgrade.query("UPDATE orders SET customs_regime='1039',market_transaction_no='MKT-001',market_agency_export=true WHERE id=$1", [existing]);
    for (const kind of [
      "market_transaction_list",
      "market_product_recognition",
      "market_operator_filing",
      "market_exemption_filing",
      "market_agency_export_agreement",
      "market_agent_export_certificate",
    ]) {
      await upgrade.query(
        "INSERT INTO order_documents (company_id,order_id,kind,path,original_name) VALUES ($1,$2,$3,$4,$5)",
        [ids.company, existing, kind, `${kind}.pdf`, `${kind}.pdf`],
      );
    }
    await migrate(drizzle(upgrade), { migrationsFolder: "drizzle" });
    assert.equal((await upgrade.query('SELECT count(*)::int AS n FROM drizzle."__drizzle_migrations"')).rows[0].n, journal.entries.length);
    console.log("Market procurement upgrade: backfill, defaults, constraints, documents and retry passed.");

    const fresh = targets.get(names[1])!;
    await migrate(drizzle(fresh), { migrationsFolder: "drizzle" });
    const freshIds = await base(fresh, "market-fresh");
    const freshOrder = await insertOrder(fresh, freshIds, "FRESH-UNDECIDED");
    assert.equal((await fresh.query("SELECT customs_regime FROM orders WHERE id=$1", [freshOrder])).rows[0].customs_regime, "undecided");
    await assert.rejects(
      fresh.query("UPDATE orders SET customs_regime='1039',tax_regime='rebate' WHERE id=$1", [freshOrder]),
      /orders_market_regime_tax_check/,
    );
    console.log("Market procurement fresh install: full journal, default and regime constraint passed.");
  } finally {
    for (const target of targets.values()) await target.end().catch(() => {});
    for (const name of created) await admin.query(`DROP DATABASE "${name}"`);
    await admin.end();
    await rm(temporary, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
