/** Full 0047 → 0048 upgrade in an isolated, disposable database. */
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
  const databaseName = `order_freight_${randomUUID().replaceAll("-", "")}`;
  const temporary = await mkdtemp(path.join(os.tmpdir(), "order-freight-"));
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
    await migrate(drizzle(target), { migrationsFolder: await upTo(47) });

    const company = (await target.query("INSERT INTO companies (name) VALUES ('Freight Upgrade QA') RETURNING id")).rows[0].id;
    const user = (await target.query("INSERT INTO users (company_id,email,password_hash,name) VALUES ($1,'freight-upgrade@example.com','unused-test-hash','Freight QA') RETURNING id", [company])).rows[0].id;
    const client = (await target.query("INSERT INTO contacts (company_id,type,company_name) VALUES ($1,'client','Freight QA Client') RETURNING id", [company])).rows[0].id;
    const lcl = (await target.query("INSERT INTO shipping_rates (company_id,destination,mode,basis,amount,currency,effective_from,created_by) VALUES ($1,'BR','lcl','per_cbm',120,'USD','2026-01-01',$2) RETURNING id", [company, user])).rows[0].id;
    const fcl = (await target.query("INSERT INTO shipping_rates (company_id,destination,mode,basis,amount,currency,usable_cbm,effective_from,created_by) VALUES ($1,'BR','fcl','per_40hq',6800,'USD',68,'2026-01-01',$2) RETURNING id", [company, user])).rows[0].id;

    await migrate(drizzle(target), { migrationsFolder: await upTo(48) });
    const rates = (await target.query("SELECT id,mode,basis,container_type,usable_cbm::float8,minimum_units::float8,volumetric_divisor FROM shipping_rates ORDER BY id")).rows;
    assert.deepEqual(rates, [
      { id: lcl, mode: "lcl", basis: "per_cbm", container_type: "", usable_cbm: 68, minimum_units: 0, volumetric_divisor: 6000 },
      { id: fcl, mode: "fcl", basis: "per_container", container_type: "40HQ", usable_cbm: 68, minimum_units: 0, volumetric_divisor: 6000 },
    ]);
    const order = (await target.query("INSERT INTO orders (company_id,order_number,client_id,created_by) VALUES ($1,'FREIGHT-QA',$2,$3) RETURNING id", [company, client, user])).rows[0].id;
    await target.query(
      `INSERT INTO order_freight_estimates (company_id,order_id,rate_id,order_version,display_currency,quote_snapshot,metrics_snapshot,result_snapshot,rates_snapshot,created_by)
       VALUES ($1,$2,$3,1,'USD','{"basis":"per_container"}','{"totalCbm":20}','{"amount":6800}','{"USD":1}',$4)`,
      [company, order, fcl, user],
    );
    assert.equal((await target.query("SELECT count(*)::int AS n FROM order_freight_estimates WHERE company_id=$1 AND order_id=$2", [company, order])).rows[0].n, 1);
    const rls = (await target.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE relname='order_freight_estimates'")).rows[0];
    assert.deepEqual(rls, { relrowsecurity: true, relforcerowsecurity: true });

    const otherCompany = (await target.query("INSERT INTO companies (name) VALUES ('Other Freight Tenant') RETURNING id")).rows[0].id;
    const otherRate = (await target.query("INSERT INTO shipping_rates (company_id,destination,mode,basis,amount,currency,effective_from) VALUES ($1,'BR','air','per_kg',10,'USD','2026-01-01') RETURNING id", [otherCompany])).rows[0].id;
    await assert.rejects(
      target.query(
        `INSERT INTO order_freight_estimates (company_id,order_id,rate_id,order_version,display_currency,quote_snapshot,metrics_snapshot,result_snapshot)
         VALUES ($1,$2,$3,2,'USD','{}','{}','{}')`,
        [company, order, otherRate],
      ),
      (error: { code?: string }) => error.code === "23503",
    );
    await target.query("DELETE FROM orders WHERE id=$1", [order]);
    assert.equal((await target.query("SELECT count(*)::int AS n FROM order_freight_estimates WHERE order_id=$1", [order])).rows[0].n, 0, "order deletion cascades to snapshots");

    await migrate(drizzle(target), { migrationsFolder: "drizzle" });
    assert.equal((await target.query('SELECT count(*)::int AS n FROM drizzle."__drizzle_migrations"')).rows[0].n, journal.entries.length, "repeat migration is a no-op");
    console.log("Order freight migration: legacy quotes, snapshot RLS/FKs, cascade and retry passed.");
  } finally {
    await target.end();
    if (created) await admin.query(`DROP DATABASE "${databaseName}"`);
    await admin.end();
    await rm(temporary, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
