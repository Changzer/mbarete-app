import test from "node:test";
import assert from "node:assert/strict";
import { computeDossierStatus, parseDossierAiReview } from "./dossier";

test("pending AI documents never satisfy a dossier checklist item", () => {
  const input = {
    customsRegime: "0110" as const,
    taxRegime: "rebate" as const,
    exportDate: null,
    hasLines: true,
    marketTransactionNo: null,
    marketAgencyExport: false,
  };
  const empty = computeDossierStatus(input, []);
  const pending = computeDossierStatus(input, [{
    id: 1,
    kind: "other",
    fapiaoType: null,
    originalName: "unclear.pdf",
    path: "/uploads/c1/unclear.pdf",
    sizeBytes: 10,
  }]);
  assert.equal(pending.uploaded, empty.uploaded);
  assert.equal(pending.outstanding, empty.outstanding);
  assert.deepEqual(pending.items, empty.items);
});

test("stored review metadata degrades safely and retains only assignable suggestions", () => {
  assert.deepEqual(parseDossierAiReview(JSON.stringify({
    reason: " Probably a packing list or an export contract ",
    suggestions: ["packing_list", "packing_list", "export_contract", "loading_video", "proforma", "invented"],
    fapiaoType: "special",
  })), {
    reason: "Probably a packing list or an export contract",
    suggestions: ["packing_list", "export_contract"],
    fapiaoType: "special",
  });
  assert.deepEqual(parseDossierAiReview("not JSON"), { reason: "", suggestions: [], fapiaoType: null });
  assert.deepEqual(parseDossierAiReview(null), { reason: "", suggestions: [], fapiaoType: null });
});
