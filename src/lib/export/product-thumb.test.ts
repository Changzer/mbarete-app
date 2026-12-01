import test from "node:test";
import assert from "node:assert/strict";
import { selectExportThumbPath } from "./product-thumb";

const images = [
  { path: "/uploads/c1/current.jpg", createdAt: "2026-12-02 10:00:00" },
  { path: "/uploads/c1/original.jpg", createdAt: "2026-11-01 10:00:00" },
];

test("a later catalog photo replaces an existing stale crop without another product save", () => {
  assert.equal(selectExportThumbPath({
    thumbPath: "/uploads/c1/thumb-old.jpg",
    thumbModifiedMs: Date.parse("2026-11-15T10:00:00Z"),
    productCreatedAt: "2026-11-01 09:00:00",
    images,
  }), "/uploads/c1/current.jpg");
});

test("an original AI crop is preserved even when its file predates the first product save", () => {
  assert.equal(selectExportThumbPath({
    thumbPath: "/uploads/c1/thumb-valid.jpg",
    thumbModifiedMs: Date.parse("2026-11-01T09:30:00Z"),
    productCreatedAt: "2026-11-01 09:45:00",
    images: [{ path: "/uploads/c1/original.jpg", createdAt: "2026-11-01 09:40:00" }],
  }), "/uploads/c1/thumb-valid.jpg");
});

test("a fresh crop newer than the later catalog photo is preserved", () => {
  assert.equal(selectExportThumbPath({
    thumbPath: "/uploads/c1/thumb-fresh.jpg",
    thumbModifiedMs: Date.parse("2026-12-02T11:00:00Z"),
    productCreatedAt: "2026-11-01 09:00:00",
    images,
  }), "/uploads/c1/thumb-fresh.jpg");
});

test("a missing thumbnail file or thumbnail path falls back to the current catalog photo", () => {
  assert.equal(selectExportThumbPath({ thumbPath: "/uploads/c1/missing.jpg", thumbModifiedMs: null, productCreatedAt: "2026-11-01 09:00:00", images }), "/uploads/c1/current.jpg");
  assert.equal(selectExportThumbPath({ thumbPath: null, thumbModifiedMs: null, productCreatedAt: "2026-11-01 09:00:00", images }), "/uploads/c1/current.jpg");
  assert.equal(selectExportThumbPath({ thumbPath: "/uploads/c1/missing.jpg", thumbModifiedMs: null, productCreatedAt: "2026-11-01 09:00:00", images: [] }), null);
});
