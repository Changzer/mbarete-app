/** Packing CBM and weight accept decimal commas; comma is never a thousands separator here. */
export function packingDecimalToNumber(value: string): number {
  const trimmed = value.trim();
  if (!trimmed) return 0;
  const comma = trimmed.lastIndexOf(",");
  const dot = trimmed.lastIndexOf(".");
  const normalized = comma >= 0 && dot >= 0
    ? comma > dot
      ? trimmed.replace(/\./g, "").replace(",", ".")
      : trimmed.replace(/,/g, "")
    : trimmed.replace(",", ".");
  return Number(normalized);
}
