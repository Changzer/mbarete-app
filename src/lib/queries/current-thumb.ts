import { selectExportThumbPath, type ProductThumbImage } from "@/lib/export/product-thumb";
import { readUploadModifiedTime } from "@/lib/export/thumbs";

/** One current-photo rule for order editing, follow-up and every exported file. */
export async function currentProductThumbPath(
  product: { thumbPath: string | null; createdAt: string } | undefined,
  images: ProductThumbImage[],
): Promise<string | null> {
  if (!product) return images[0]?.path ?? null;
  const thumbModifiedMs = product.thumbPath ? await readUploadModifiedTime(product.thumbPath) : null;
  return selectExportThumbPath({
    thumbPath: product.thumbPath || null,
    thumbModifiedMs,
    productCreatedAt: product.createdAt,
    images,
  });
}
