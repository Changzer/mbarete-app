import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, utimes, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { currentProductThumbPath } from "./current-thumb";

test("the shared resolver replaces an old crop and preserves a deliberately fresh one", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "current-thumb-"));
  const previous = process.env.UPLOADS_DIR;
  process.env.UPLOADS_DIR = root;
  try {
    await mkdir(path.join(root, "c1"), { recursive: true });
    const thumb = "/uploads/c1/thumb.jpg";
    const current = "/uploads/c1/current.jpg";
    await writeFile(path.join(root, "c1", "thumb.jpg"), "thumb");
    await writeFile(path.join(root, "c1", "current.jpg"), "current");
    const images = [{ path: current, createdAt: "2026-12-02 10:00:00" }];
    const product = { thumbPath: thumb, createdAt: "2026-11-01 09:00:00" };

    await utimes(path.join(root, "c1", "thumb.jpg"), new Date("2026-11-15T10:00:00Z"), new Date("2026-11-15T10:00:00Z"));
    assert.equal(await currentProductThumbPath(product, images), current);

    await utimes(path.join(root, "c1", "thumb.jpg"), new Date("2026-12-02T11:00:00Z"), new Date("2026-12-02T11:00:00Z"));
    assert.equal(await currentProductThumbPath(product, images), thumb, "a newer deliberate crop is preserved");
    assert.equal(await currentProductThumbPath(undefined, images), current, "a deleted product falls back to the first catalog photo");

    const missing = "/uploads/c1/missing.jpg";
    const available = "/uploads/c1/available.jpg";
    await writeFile(path.join(root, "c1", "available.jpg"), "available");
    const candidates = [
      { path: missing, createdAt: "2026-12-03 10:00:00" },
      { path: available, createdAt: "2026-12-02 10:00:00" },
    ];
    assert.equal(await currentProductThumbPath(undefined, candidates), available, "a deleted product skips a missing first catalog file");
    assert.equal(await currentProductThumbPath({ thumbPath: null, createdAt: product.createdAt }, candidates), available, "an uncropped product skips a missing first catalog file");
    await utimes(path.join(root, "c1", "thumb.jpg"), new Date("2026-12-04T10:00:00Z"), new Date("2026-12-04T10:00:00Z"));
    assert.equal(await currentProductThumbPath(product, candidates), thumb, "a missing catalog file does not invalidate a deliberately fresh crop");
  } finally {
    if (previous === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = previous;
    await rm(root, { recursive: true, force: true });
  }
});
