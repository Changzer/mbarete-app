import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { DESTINATIONS, FREIGHT_MODES, latestFreightRates } from "@/lib/freight-estimate";
import type { ShippingRateRow as StoredShippingRate } from "@/lib/queries/freight";
import { formatMoney } from "@/lib/money";

export type ShippingRateRow = StoredShippingRate & { createdByName: string | null };

export function ShippingRatesManager({ rows, asOf }: { rows: ShippingRateRow[]; asOf: string }) {
  const t = useTranslations("settings");
  const latest = latestFreightRates(rows, asOf);

  return (
    <div className="flex flex-col gap-6" data-testid="shipping-rates">
      <p className="text-sm text-sub">{t("shippingHelp")}</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" data-testid="shipping-current">
        {DESTINATIONS.map((destination) => (
          <div key={destination} className="rounded-[12px] border border-line bg-surface p-3">
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-sub">{t(`destination_${destination}`)}</p>
            <dl className="mt-1.5 grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1.5">
              {FREIGHT_MODES.map((mode) => {
                const row = latest.get(`${destination}:${mode}`);
                return (
                  <div key={mode} className="contents" data-testid={`shipping-current-${destination}-${mode}`}>
                    <dt className="font-mono text-[11px] font-semibold uppercase text-sub">{t(`mode_${mode}`)}</dt>
                    {row ? (
                      <dd className="min-w-0">
                        <p className="font-mono text-[16px] font-extrabold leading-tight tabular-nums text-ink">
                          {formatMoney(row.amount, row.currency)} <span className="text-[12px] font-medium text-sub">{t(`basis_${row.basis}`)}</span>
                        </p>
                        <p className="font-mono text-[11px] text-sub">{row.origin || "—"} · {t("since")} {row.effectiveFrom}</p>
                      </dd>
                    ) : <dd className="text-[12px] text-warn">{t("noRateYet")}</dd>}
                  </div>
                );
              })}
            </dl>
          </div>
        ))}
      </div>

      <div className="overflow-x-auto rounded-lg border border-line bg-surface">
        <table className="w-full text-sm" data-testid="shipping-history">
          <thead className="border-b border-line bg-surface-2 text-left text-sub">
            <tr>
              <th className="px-4 py-2 font-medium">{t("effectiveFrom")}</th>
              <th className="px-4 py-2 font-medium">{t("destination")}</th>
              <th className="px-4 py-2 font-medium">{t("mode")}</th>
              <th className="px-4 py-2 font-medium">{t("amount")}</th>
              <th className="px-4 py-2 font-medium">{t("route")}</th>
              <th className="px-4 py-2 font-medium">{t("note")}</th>
              <th className="px-4 py-2 font-medium">{t("recordedBy")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.length === 0 ? (
              <tr><td colSpan={7} className="px-4 py-3 text-sub">{t("noRates")}</td></tr>
            ) : rows.map((row) => (
              <tr key={row.id} data-testid={`shipping-row-${row.id}`}>
                <td className="px-4 py-2 font-mono text-ink">{row.effectiveFrom}</td>
                <td className="px-4 py-2 text-ink">{t(`destination_${row.destination}`)}</td>
                <td className="px-4 py-2 text-ink">
                  <span className="font-mono text-[12px] font-semibold uppercase">{t(`mode_${row.mode}`)}</span>
                  {latest.get(`${row.destination}:${row.mode}`)?.id === row.id ? <Badge variant="success" className="ml-2">{t("inForce")}</Badge>
                    : row.effectiveFrom > asOf ? <Badge variant="secondary" className="ml-2">{t("scheduled")}</Badge> : null}
                </td>
                <td className="px-4 py-2 font-mono tabular-nums text-ink">
                  {formatMoney(row.amount, row.currency)} <span className="text-sub">{t(`basis_${row.basis}`)}</span>
                  {row.basis === "per_container" ? <span className="text-sub"> · {row.usableCbm} m³</span> : null}
                </td>
                <td className="px-4 py-2 text-sub">{row.origin || "—"}</td>
                <td className="px-4 py-2 text-sub">{row.note}</td>
                <td className="px-4 py-2 text-sub">{row.createdByName ?? "—"} · {row.createdAt.slice(0, 10)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
