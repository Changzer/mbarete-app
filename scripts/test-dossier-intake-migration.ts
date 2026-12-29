/** Upgrade 0049 → 0050 and fresh-install verification in disposable databases. */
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
  const temporary = await mkdtemp(path.join(os.tmpdir(), "dossier-review-migration-"));
  const journal = JSON.parse(await readFile("drizzle/meta/_journal.json", "utf8"));
  const names = [`dossier_review_upgrade_${randomUUID().replaceAll("-", "")}`, `dossier_review_fresh_${randomUUID().replaceAll("-", "")}`];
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
    const seed = async (target: Client, prefix: string) => {
      const company = (await target.query("INSERT INTO companies (name) VALUES ($1) RETURNING id", [prefix])).rows[0].id;
      const user = (await target.query("INSERT INTO users (company_id,email,password_hash,name) VALUES ($1,$2,'unused-test-hash','QA') RETURNING id", [company, `${prefix}@example.com`])).rows[0].id;
      const contact = (await target.query("INSERT INTO contacts (company_id,type,company_name) VALUES ($1,'client','QA Client') RETURNING id", [company])).rows[0].id;
      const order = (await target.query("INSERT INTO orders (company_id,order_number,client_id,created_by) VALUES ($1,$2,$3,$4) RETURNING id", [company, prefix, contact, user])).rows[0].id;
      const document = (await target.query(
        "INSERT INTO order_documents (company_id,order_id,kind,path,original_name,size_bytes,uploaded_by) VALUES ($1,$2,'other','/uploads/existing.pdf','existing.pdf',10,$3) RETURNING id",
        [company, order, user],
      )).rows[0].id;
      return { company, order, user, document };
    };
    const review = JSON.stringify({ reason: "Probably a packing list", suggestions: ["packing_list"], fapiaoType: null });

    const upgrade = targets.get(names[0])!;
    await migrate(drizzle(upgrade), { migrationsFolder: await upTo(49) });
    const before = await seed(upgrade, "dossier-review-upgrade");
    await migrate(drizzle(upgrade), { migrationsFolder: await upTo(50) });
    assert.equal((await upgrade.query("SELECT ai_review FROM order_documents WHERE id=$1", [before.document])).rows[0].ai_review, null);
    const pending = (await upgrade.query(
      "INSERT INTO order_documents (company_id,order_id,kind,path,original_name,size_bytes,uploaded_by,ai_review) VALUES ($1,$2,'other','/uploads/pending.pdf','pending.pdf',20,$3,$4) RETURNING id,path",
      [before.company, before.order, before.user, review],
    )).rows[0];
    assert.deepEqual(JSON.parse((await upgrade.query("SELECT ai_review FROM order_documents WHERE id=$1", [pending.id])).rows[0].ai_review), JSON.parse(review));
    await upgrade.query("UPDATE order_documents SET kind='packing_list',ai_review=NULL WHERE id=$1", [pending.id]);
    assert.deepEqual((await upgrade.query("SELECT kind,path,ai_review FROM order_documents WHERE id=$1", [pending.id])).rows[0], {
      kind: "packing_list",
      path: "/uploads/pending.pdf",
      ai_review: null,
    });
    await migrate(drizzle(upgrade), { migrationsFolder: "drizzle" });
    assert.equal((await upgrade.query('SELECT count(*)::int AS n FROM drizzle."__drizzle_migrations"')).rows[0].n, journal.entries.length);
    console.log("Dossier review upgrade: existing rows, pending metadata, assignment and retry passed.");

    const fresh = targets.get(names[1])!;
    await migrate(drizzle(fresh), { migrationsFolder: "drizzle" });
    const freshIds = await seed(fresh, "dossier-review-fresh");
    await fresh.query(
      "INSERT INTO order_documents (company_id,order_id,kind,path,original_name,size_bytes,uploaded_by,ai_review) VALUES ($1,$2,'other','/uploads/fresh-pending.pdf','fresh-pending.pdf',20,$3,$4)",
      [freshIds.company, freshIds.order, freshIds.user, review],
    );
    assert.equal((await fresh.query("SELECT ai_review FROM order_documents WHERE id=$1", [freshIds.document])).rows[0].ai_review, null);
    assert.equal((await fresh.query("SELECT count(*)::int AS n FROM order_documents WHERE ai_review IS NOT NULL")).rows[0].count, 1);
    console.log("Dossier review fresh install: nullable default and pending metadata passed.");
  } finally {
    for (const target of targets.values()) await target.end().catch(() => {});
    for (const name of created) await admin.query(`DROP DATABASE "${name}"`);
    await admin.end();
    await rm(temporary, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
