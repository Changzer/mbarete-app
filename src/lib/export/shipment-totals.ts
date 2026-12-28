export type ShipmentTotalLine = {
  quantity: number;
  cartons: number | null;
  cartonCbm: number;
  cartonWeightKg: number;
  lineCbm: number;
  lineWeightKg: number;
};

export function summarizeShipmentLines(lines: ShipmentTotalLine[]) {
  const shipped = lines.filter((line) => line.quantity > 0);
  const totalCbm = shipped.reduce((sum, line) => sum + line.lineCbm, 0);
  const totalWeightKg = shipped.reduce((sum, line) => sum + line.lineWeightKg, 0);
  const volumeMissing = shipped.some((line) => !(line.cartonCbm > 0) || !(line.lineCbm > 0));
  const weightMissing = shipped.some((line) => !(line.cartonWeightKg > 0) || !(line.lineWeightKg > 0));
  return {
    totalCartons: shipped.reduce((sum, line) => sum + (line.cartons ?? 0), 0),
    totalCbm,
    totalWeightKg,
    volumePartial: totalCbm > 0 && volumeMissing,
    weightPartial: totalWeightKg > 0 && weightMissing,
    measurementsPartial: volumeMissing || weightMissing,
  };
}

export function formatShipmentTotal(value: number, formatted: string, partial: boolean): string {
  if (value <= 0) return "—";
  return partial ? `≥ ${formatted}` : formatted;
}
