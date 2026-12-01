import { getImageDetailsByProduct, getProducts } from "@/lib/queries/catalog";
import { selectExportThumbPath } from "@/lib/export/product-thumb";
import { readUploadModifiedTime } from "@/lib/export/thumbs";

/**
 * The on-screen proforma's line photos, as /uploads URLs. Same
 * current-crop-or-first-catalog-photo choice the PDF/XLSX exports make
 * (product-thumb.ts), so the page and the downloaded files never disagree.
 * The ?w=128 resize keeps a long quote from downloading full-size photos.
 */
export async function getOrderLineThumbs(
  companyId: number,
  rows: { productId: number }[],
): Promise<Map<number, string>> {
  const urls = new Map<number, string>();
  const [productRows, imagesByProduct] = await Promise.all([
    getProducts(companyId),
    getImageDetailsByProduct(rows.map((r) => r.productId)),
  ]);
  const productMap = new Map(productRows.map((p) => [p.id, p]));
  await Promise.all(
    [...new Set(rows.map((r) => r.productId))].map(async (productId) => {
      const product = productMap.get(productId);
      const thumbModifiedMs = product?.thumbPath
        ? await readUploadModifiedTime(product.thumbPath)
        : null;
      const path = selectExportThumbPath({
        thumbPath: product?.thumbPath || null,
        thumbModifiedMs,
        productCreatedAt: product?.createdAt ?? "",
        images: imagesByProduct.get(productId) ?? [],
      });
      if (path) urls.set(productId, `${path}?w=128`);
    }),
  );
  return urls;
}
