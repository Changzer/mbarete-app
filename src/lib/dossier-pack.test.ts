import test from "node:test";
import assert from "node:assert/strict";
import { buildDossierReadme, catalogRows, dossierDigest } from "./dossier-pack";
import { computeDeadlines, computeDossierStatus } from "./dossier";

test("the digest covers numbered document files only and is order-independent", () => {
  const a = dossierDigest([
    { path: "310120261234567890/01_报关单_a.pdf", sha256: "aa" },
    { path: "310120261234567890/README.txt", sha256: "r1" },
    { path: "310120261234567890/manifest.json", sha256: "m1" },
    { path: "310120261234567890/00_单证目录.xlsx", sha256: "x1" },
  ]);
  const b = dossierDigest([
    { path: "310120261234567890/00_单证目录.xlsx", sha256: "x2" },
    { path: "310120261234567890/01_报关单_a.pdf", sha256: "aa" },
    { path: "310120261234567890/README.txt", sha256: "r2" },
  ]);
  assert.equal(a, b);
  assert.notEqual(a, dossierDigest([{ path: "310120261234567890/01_报关单_a.pdf", sha256: "ab" }]));
});

test("the catalog reads like the accountant's sheet: number, label, tick, note", () => {
  const status = computeDossierStatus({ customsRegime: "0110", taxRegime: "rebate", exportDate: null, hasLines: true, marketTransactionNo: null, marketAgencyExport: false }, [
    { id: 1, kind: "customs_declaration", fapiaoType: null, originalName: "a.pdf", path: "/uploads/c1/a.pdf", sizeBytes: 1 },
  ]);
  const rows = catalogRows(status, new Map([[1, ["01_报关单_a.pdf"]]]));
  assert.equal(rows.length, 19);
  assert.equal(rows[0].check, "✓");
  assert.equal(rows[0].files, "01_报关单_a.pdf");
  assert.equal(rows[7].check, "✓");
  assert.equal(rows[7].status, "auto");
  assert.equal(rows[1].check, "✗");
  assert.match(rows[5].note, /13%\/3%增值税专用发票/);
});

test("the README states the regime, the ten-year retention and the deadlines", () => {
  const text = buildDossierReadme({
    companyName: "Mbarete",
    orderNumber: "ORD-1",
    customsDeclarationNo: "310120261234567890",
    regime: "exempt",
    deadlines: computeDeadlines("2026-06-10"),
    exportDate: "2026-06-10",
    generatedAt: "2026-09-10T00:00:00Z",
    digest: "abc",
  });
  assert.match(text, /310120261234567890/);
  assert.match(text, /出口免税/);
  assert.match(text, /10年/);
  assert.match(text, /2026年第5号/);
  assert.match(text, /2027-04-30/);
  assert.match(text, /2029-06-10/);
  assert.match(text, /转入成本/);
});

test("1039 uses its own catalog and filing-month README without general-trade legal wording", () => {
  const status = computeDossierStatus({
    customsRegime: "1039",
    taxRegime: "exempt",
    exportDate: "2026-06-15",
    hasLines: true,
    marketTransactionNo: "MKT-001",
    marketAgencyExport: false,
  }, []);
  const rows = catalogRows(status, new Map(), "1039");
  assert.equal(rows.length, 7);
  assert.equal(rows.some((row) => row.zh === "进项发票"), false);
  const text = buildDossierReadme({
    companyName: "Mbarete",
    orderNumber: "ORD-1039",
    customsDeclarationNo: "310120261234567890",
    customsRegime: "1039",
    regime: "exempt",
    marketTransactionNo: "MKT-001",
    marketFilingMonth: "2026-07",
    deadlines: status.deadlines,
    exportDate: "2026-06-15",
    generatedAt: "2026-09-10T00:00:00Z",
    digest: "abc",
  });
  assert.match(text, /市场采购1039单证归集/);
  assert.match(text, /MKT-001/);
  assert.match(text, /2026-07/);
  assert.ok(!text.includes("第四十六条"));
  assert.ok(!text.includes("36个月申报上限"));
  assert.ok(!text.includes("保存期限10年"));
});
