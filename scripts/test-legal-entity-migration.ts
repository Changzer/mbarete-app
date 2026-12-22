/** Full 0048 → 0049 upgrade in an isolated, disposable database. */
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
  const databaseName = `legal_entities_${randomUUID().replaceAll("-", "")}`;
  const temporary = await mkdtemp(path.join(os.tmpdir(), "legal-entities-"));
  const url = new URL(process.env.DATABASE_ADMIN_URL);
  url.pathname = `/${databaseName}`;
  const target = new Client({ connectionString: url.href });
  await admin.connect();
  let created = false;
  try {
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    await target.connect();
    const journal = JSON.parse(await readFile("drizzle/meta/_journal.json", "utf8"));
    const upTo = async (idx: number) => {
      const folder = path.join(temporary, `upto-${idx}`);
      const entries = journal.entries.filter((entry: { idx: number }) => entry.idx <= idx);
      await mkdir(path.join(folder, "meta"), { recursive: true });
      await writeFile(path.join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
      for (const entry of entries) await copyFile(`drizzle/${entry.tag}.sql`, path.join(folder, `${entry.tag}.sql`));
      return folder;
    };
    await migrate(drizzle(target), { migrationsFolder: await upTo(48) });
    const company = (await target.query("INSERT INTO companies (name) VALUES ('Shared Workspace QA') RETURNING id")).rows[0].id;
    await target.query("INSERT INTO company_profile (company_id,company_name,tax_id,functional_currency) VALUES ($1,'Primary Seller QA','PRIMARY-TAX','USD')", [company]);
    const user = (await target.query("INSERT INTO users (company_id,email,password_hash,name) VALUES ($1,'legal-upgrade@example.com','unused-test-hash','Legal QA') RETURNING id", [company])).rows[0].id;
    const client = (await target.query("INSERT INTO contacts (company_id,type,company_name) VALUES ($1,'client','Shared Client') RETURNING id", [company])).rows[0].id;
    const account = (await target.query("INSERT INTO bank_accounts (company_id,label,currency,track_balance,opening_date) VALUES ($1,'Tailong Primary','CNY',true,'2026-01-01') RETURNING id", [company])).rows[0].id;
    const order = (await target.query("INSERT INTO orders (company_id,order_number,client_id,created_by,status,bank_account_id) VALUES ($1,'LEGAL-QA',$2,$3,'confirmed',$4) RETURNING id", [company, client, user, account])).rows[0].id;
    await target.query("INSERT INTO order_payments (company_id,order_id,direction,amount,currency,paid_on,cash_account_id) VALUES ($1,$2,'in',100,'CNY','2026-01-01',$3)", [company, order, account]);
    await target.query("INSERT INTO order_expenses (company_id,order_id,category,amount,currency,spent_on,account_id) VALUES ($1,$2,'freight',20,'CNY','2026-01-01',$3)", [company, order, account]);

    await migrate(drizzle(target), { migrationsFolder: await upTo(49) });
    const primary = (await target.query("SELECT * FROM legal_entities WHERE company_id=$1 AND is_primary=true", [company])).rows[0];
    assert.equal(primary.company_name, "Primary Seller QA");
    assert.equal(primary.tax_id, "PRIMARY-TAX");
    assert.equal((await target.query("SELECT legal_entity_id FROM orders WHERE id=$1", [order])).rows[0].legal_entity_id, primary.id);
    assert.equal((await target.query("SELECT legal_entity_id FROM bank_accounts WHERE id=$1", [account])).rows[0].legal_entity_id, primary.id);
    assert.equal((await target.query("SELECT legal_entity_id FROM order_payments WHERE order_id=$1", [order])).rows[0].legal_entity_id, primary.id);
    assert.equal((await target.query("SELECT legal_entity_id FROM order_expenses WHERE order_id=$1", [order])).rows[0].legal_entity_id, primary.id);
    assert.equal(Number((await target.query("SELECT sum(amount)::float8 AS total FROM order_payments WHERE order_id=$1", [order])).rows[0].total), 100);
    assert.equal(Number((await target.query("SELECT sum(amount)::float8 AS total FROM order_expenses WHERE order_id=$1", [order])).rows[0].total), 20);
    const rls = (await target.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE relname='legal_entities'")).rows[0];
    assert.deepEqual(rls, { relrowsecurity: true, relforcerowsecurity: true });

    const secondary = (await target.query("INSERT INTO legal_entities (company_id,name,short_code,color,company_name) VALUES ($1,'Secondary Seller','SECOND','blue','Secondary Seller QA') RETURNING id", [company])).rows[0].id;
    const secondaryAccount = (await target.query("INSERT INTO bank_accounts (company_id,legal_entity_id,label,currency,track_balance,opening_date) VALUES ($1,$2,'Tailong Secondary','CNY',true,'2026-01-01') RETURNING id", [company, secondary])).rows[0].id;
    assert.ok(secondaryAccount, "each legal entity can track its own CNY account");
    await assert.rejects(target.query("UPDATE orders SET bank_account_id=$1 WHERE id=$2", [secondaryAccount, order]), (error: { code?: string }) => error.code === "23503");
    await assert.rejects(
      target.query("INSERT INTO order_payments (company_id,legal_entity_id,order_id,direction,amount,currency,paid_on) VALUES ($1,$2,$3,'in',10,'CNY','2026-01-02')", [company, secondary, order]),
      (error: { code?: string }) => error.code === "23503",
    );
    await assert.rejects(
      target.query("INSERT INTO order_payments (company_id,legal_entity_id,order_id,direction,amount,currency,paid_on,cash_account_id) VALUES ($1,$2,$3,'in',10,'CNY','2026-01-02',$4)", [company, primary.id, order, secondaryAccount]),
      (error: { code?: string }) => error.code === "23503",
    );
    await target.query("INSERT INTO order_payments (company_id,legal_entity_id,order_id,direction,amount,currency,paid_on,cash_account_id) VALUES ($1,$2,$3,'in',10,'CNY','2026-01-02',$4)", [company, primary.id, order, account]);
    assert.equal(Number((await target.query("SELECT sum(amount)::float8 AS total FROM order_payments WHERE order_id=$1", [order])).rows[0].total), 110);
    const legacyOrder = (await target.query("INSERT INTO orders (company_id,order_number,client_id,created_by) VALUES ($1,'LEGACY-NULL-ISSUER',$2,$3) RETURNING id", [company, client, user])).rows[0].id;
    await target.query("INSERT INTO order_payments (company_id,order_id,direction,amount,currency,paid_on) VALUES ($1,$2,'in',5,'CNY','2026-01-01')", [company, legacyOrder]);
    await target.query("INSERT INTO order_expenses (company_id,order_id,category,amount,currency,spent_on) VALUES ($1,$2,'other',2,'CNY','2026-01-01')", [company, legacyOrder]);
    await target.query("DELETE FROM orders WHERE id=$1", [legacyOrder]);
    assert.equal((await target.query("SELECT count(*)::int AS n FROM order_payments WHERE order_id=$1", [legacyOrder])).rows[0].n, 0, "legacy payments still cascade");
    assert.equal((await target.query("SELECT count(*)::int AS n FROM order_expenses WHERE order_id=$1", [legacyOrder])).rows[0].n, 0, "legacy expenses still cascade");

    await migrate(drizzle(target), { migrationsFolder: "drizzle" });
    assert.equal((await target.query('SELECT count(*)::int AS n FROM drizzle."__drizzle_migrations"')).rows[0].n, journal.entries.length, "repeat migration is a no-op");
    console.log("Legal entity migration: backfill, money preservation, separate currency accounts, tenant RLS and cross-entity FKs passed.");
  } finally {
    await target.end();
    if (created) await admin.query(`DROP DATABASE "${databaseName}"`);
    await admin.end();
    await rm(temporary, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
