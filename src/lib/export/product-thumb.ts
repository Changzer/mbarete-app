export type ProductThumbImage = { path: string; createdAt: string };

function timestampMs(value: string): number {
  const parsed = Date.parse(value.includes("T") ? value : `${value.replace(" ", "T")}Z`);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function selectExportThumbPath({
  thumbPath,
  thumbModifiedMs,
  productCreatedAt,
  images,
}: {
  thumbPath: string | null;
  thumbModifiedMs: number | null;
  productCreatedAt: string;
  images: ProductThumbImage[];
}): string | null {
  const firstCatalogPhoto = images[0]?.path ?? null;
  if (!thumbPath || thumbModifiedMs === null) return firstCatalogPhoto;
  const productCreatedMs = timestampMs(productCreatedAt);
  const newestLaterPhotoMs = Math.max(0, ...images
    .filter((image) => timestampMs(image.createdAt) > productCreatedMs)
    .map((image) => timestampMs(image.createdAt)));
  return newestLaterPhotoMs > thumbModifiedMs ? firstCatalogPhoto : thumbPath;
}
