import test from "node:test";
import assert from "node:assert/strict";
import { parsePartiesSnapshot, refreshClientSnapshot } from "./parties-snapshot";

const client = {
  companyName: "Original client",
  boothLocation: "Original address",
  taxId: "OLD-TAX",
  contactPerson: "Original contact",
  phone: "+1 100",
  email: "old@example.com",
  whatsapp: "old-whatsapp",
  wechat: "old-wechat",
};
const raw = JSON.stringify({
  v: 1,
  legalEntityId: 7,
  frozenAt: "2026-01-01T00:00:00.000Z",
  client: {
    companyName: "Original client",
    address: "Original address",
    taxId: "OLD-TAX",
    contactPerson: "Original contact",
    phone: "+1 100",
    email: "old@example.com",
    whatsapp: "old-whatsapp",
    wechat: "old-wechat",
  },
  seller: { companyName: "Original seller", addressLines: "Seller address", phone: "", email: "", website: "", taxId: "", incoterms: "FOB", paymentTerms: "Deposit", footerNote: "", validityDays: 30 },
  bank: { bankName: "Original bank", accountName: "Seller", accountNumber: "123", swift: "", bankAddress: "" },
});

test("an unchanged client keeps the original snapshot byte-for-byte", () => {
  assert.equal(refreshClientSnapshot(raw, client), raw);
});

test("a deliberate order save refreshes only the changed client block", () => {
  const updated = refreshClientSnapshot(raw, { ...client, companyName: "Updated client", boothLocation: "New address" }, new Date("2026-12-23T01:02:03Z"));
  const parsed = parsePartiesSnapshot(updated)!;
  assert.equal(parsed.client?.companyName, "Updated client");
  assert.equal(parsed.client?.address, "New address");
  assert.equal(parsed.frozenAt, "2026-12-23T01:02:03.000Z");
  assert.equal(parsed.legalEntityId, 7);
  assert.deepEqual(parsed.seller, parsePartiesSnapshot(raw)!.seller);
  assert.deepEqual(parsed.bank, parsePartiesSnapshot(raw)!.bank);
});

test("missing or unreadable historical snapshots are not replaced", () => {
  assert.equal(refreshClientSnapshot(null, client), null);
  assert.equal(refreshClientSnapshot("not-json", client), "not-json");
});
