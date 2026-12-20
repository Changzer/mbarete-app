"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Ship } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OrderSection } from "@/components/orders/order-section";
import { calculateFreight, type FreightMetrics, type FreightQuote, type FreightSnapshot } from "@/lib/freight-estimate";
import { freightQuoteSchema } from "@/lib/shipping-rate-schema";
import { saveOrderFreightEstimate } from "@/lib/actions/order-freight";
import type { CurrencyRates } from "@/lib/calculations";
import { formatCbm } from "@/lib/calculations";

export type FreightDraft = {
  destination: "BR" | "PY";
  mode: FreightQuote["mode"];
  basis: FreightQuote["basis"];
  amount: string;
  currency: string;
  usableCbm: string;
  minimumUnits: string;
  minimumAmount: string;
  fixedAmount: string;
  volumetricDivisor: string;
  containerType: FreightQuote["containerType"];
  maxWeightKg: string;
  origin: string;
  effectiveFrom: string;
  note: string;
  containerCount: string;
};

const DEFAULT_BASIS = { lcl: "per_cbm", fcl: "per_container", air: "per_kg" } as const;
const MODE_BASES = {
  lcl: ["per_cbm", "flat"],
  fcl: ["per_container", "flat"],
  air: ["per_kg", "flat"],
} as const;

export function freightDraftFromQuote(quote: FreightQuote): FreightDraft {
  return {
    ...quote,
    amount: String(quote.amount),
    usableCbm: String(quote.usableCbm),
    minimumUnits: String(quote.minimumUnits),
    minimumAmount: String(quote.minimumAmount),
    fixedAmount: String(quote.fixedAmount),
    volumetricDivisor: String(quote.volumetricDivisor),
    maxWeightKg: String(quote.maxWeightKg),
    containerCount: String(quote.containerCount),
  };
}

export function emptyFreightDraft(targetCurrency: string, quotes: FreightQuote[]): FreightDraft {
  if (quotes[0]) return freightDraftFromQuote(quotes[0]);
  return {
    destination: "BR",
    mode: "lcl",
    basis: "per_cbm",
    amount: "",
    currency: targetCurrency || "USD",
    usableCbm: "68",
    minimumUnits: "0",
    minimumAmount: "0",
    fixedAmount: "0",
    volumetricDivisor: "6000",
    containerType: "40HQ",
    maxWeightKg: "0",
    origin: "",
    effectiveFrom: new Date().toISOString().slice(0, 10),
    note: "",
    containerCount: "1",
  };
}

export function parseFreightDraft(draft: FreightDraft): FreightQuote | null {
  const parsed = freightQuoteSchema.safeParse(draft);
  return parsed.success ? parsed.data : null;
}

function money(amount: number, currency: string) {
  return `${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
}

function Summary({ metrics, result }: { metrics: FreightMetrics; result: ReturnType<typeof calculateFreight> | null }) {
  const t = useTranslations("orders");
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-3 gap-2 rounded-[10px] bg-surface-2 p-3 text-center">
        <div><p className="text-[11px] text-sub">{t("totalCartons")}</p><p className="font-mono font-semibold text-ink">{metrics.totalCartons}</p></div>
        <div><p className="text-[11px] text-sub">{t("totalCbm")}</p><p className="font-mono font-semibold text-ink">{formatCbm(metrics.totalCbm)} m³</p></div>
        <div><p className="text-[11px] text-sub">{t("totalWeight")}</p><p className="font-mono font-semibold text-ink">{metrics.totalWeightKg.toFixed(2)} kg</p></div>
      </div>
      {result ? (
        <div className="rounded-[10px] border border-line p-3" data-testid="freight-result">
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-sub">{t("freightEstimated")}</p>
          <p className="mt-1 font-mono text-[22px] font-extrabold text-ink" data-testid="freight-amount">
            {result.amount === null ? "—" : money(result.amount, result.currency)}
          </p>
          {result.convertedAmount !== null && result.targetCurrency !== result.currency ? (
            <p className="text-[13px] text-sub" data-testid="freight-converted">≈ {money(result.convertedAmount, result.targetCurrency)}</p>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-sub">
            {result.chargeableCbm !== null ? <span>{t("freightChargeableCbm", { value: formatCbm(result.chargeableCbm) })}</span> : null}
            {result.chargeableWeightKg !== null ? <span>{t("freightChargeableKg", { value: result.chargeableWeightKg.toFixed(2) })}</span> : null}
            {result.volumetricWeightKg !== null ? <span>{t("freightVolumetricKg", { value: result.volumetricWeightKg.toFixed(2) })}</span> : null}
            {result.capacityCbm !== null ? <span>{t("freightCapacity", { value: result.capacityCbm.toFixed(1) })}</span> : null}
          </div>
          {result.minimumApplied ? <p className="mt-2 text-[11.5px] text-warn">{t("freightMinimumApplied")}</p> : null}
          {result.overCapacity ? <p className="mt-2 text-[11.5px] font-semibold text-danger" data-testid="freight-over-capacity">{t("freightOverCapacity")}</p> : null}
          {result.missing.includes("currency") ? <p className="mt-2 text-[11.5px] text-warn">{t("freightMissingCurrency")}</p> : null}
        </div>
      ) : (
        <p className="rounded-[10px] bg-warn-soft px-3 py-2 text-[12px] text-warn" role="alert">{t("freightInvalid")}</p>
      )}
      {metrics.missingVolume || metrics.missingWeight ? (
        <p className="rounded-[10px] bg-warn-soft px-3 py-2 text-[11.5px] leading-relaxed text-warn" data-testid="freight-incomplete">
          {t("freightMissingMeasurements", { fields: [metrics.missingVolume ? "CBM" : "", metrics.missingWeight ? "kg" : ""].filter(Boolean).join(" / ") })}
        </p>
      ) : null}
      {metrics.estimatedCarton ? <p className="text-[11px] text-warn">{t("estimatedCartonsIncluded")}</p> : null}
      <p className="text-[11px] leading-relaxed text-sub">{t("freightScope")}</p>
    </div>
  );
}

export function FreightEstimateEditor({
  value,
  onChange,
  metrics,
  targetCurrency,
  rates,
  quotes,
  history,
  actual,
  onSave,
  pending = false,
  message,
}: {
  value: FreightDraft | null;
  onChange: (value: FreightDraft) => void;
  metrics: FreightMetrics;
  targetCurrency: string;
  rates: CurrencyRates;
  quotes: FreightQuote[];
  history?: FreightSnapshot[];
  actual?: { amount: number; currency: string; count: number; incomplete: boolean };
  onSave?: () => void;
  pending?: boolean;
  message?: { kind: "ok" | "error"; text: string } | null;
}) {
  const t = useTranslations("orders");
  const quote = value ? parseFreightDraft(value) : null;
  const result = quote ? calculateFreight(quote, metrics, targetCurrency, rates) : null;
  const latest = value ? quotes.find((candidate) => candidate.destination === value.destination && candidate.mode === value.mode) : undefined;
  const currencies = [...new Set([targetCurrency, ...Object.keys(rates), value?.currency ?? "USD"])];

  const description = result?.amount !== null && result
    ? `${t(`freightMode_${quote!.mode}`)} · ${money(result.amount, result.currency)}`
    : value ? t("freightIncomplete") : t("freightEmpty");

  return (
    <OrderSection
      title={<span className="flex items-center gap-2"><Ship className="h-4 w-4 text-action-chrome" />{t("freightTitle")}</span>}
      description={description}
      className="mt-4"
      defaultOpen={Boolean(value)}
      data-testid="freight-estimate"
    >
      {!value ? (
        <div className="flex flex-col gap-3">
          <Button type="button" variant="outline" className="self-start" onClick={() => onChange(emptyFreightDraft(targetCurrency, quotes))} data-testid="freight-add">
            {t("freightAdd")}
          </Button>
          {actual ? <p className="rounded-[10px] bg-surface-2 px-3 py-2 text-[12px] text-sub" data-testid="freight-actual">{t("freightActual", { amount: money(actual.amount, actual.currency), count: actual.count })}{actual.incomplete ? ` ${t("freightActualIncomplete")}` : ""}</p> : null}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <p className="max-w-xl text-[12px] leading-relaxed text-sub">{t("freightHelp")}</p>
            {latest ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => onChange(freightDraftFromQuote(latest))} data-testid="freight-use-latest">
                {t("freightUseLatest")}
              </Button>
            ) : null}
          </div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Field label={t("freightDestination")} id="freight-destination">
              <select id="freight-destination" className="h-9 rounded-md border border-line bg-surface px-2 text-sm" value={value.destination} onChange={(event) => onChange({ ...value, destination: event.target.value as "BR" | "PY" })} data-testid="freight-destination">
                <option value="BR">{t("freightDestination_BR")}</option><option value="PY">{t("freightDestination_PY")}</option>
              </select>
            </Field>
            <Field label={t("freightMode")} id="freight-mode">
              <select id="freight-mode" className="h-9 rounded-md border border-line bg-surface px-2 text-sm" value={value.mode} onChange={(event) => {
                const mode = event.target.value as FreightQuote["mode"];
                onChange({ ...value, mode, basis: DEFAULT_BASIS[mode], containerType: mode === "fcl" ? value.containerType || "40HQ" : value.containerType });
              }} data-testid="freight-mode">
                <option value="lcl">{t("freightMode_lcl")}</option><option value="fcl">{t("freightMode_fcl")}</option><option value="air">{t("freightMode_air")}</option>
              </select>
            </Field>
            <Field label={t("freightBasis")} id="freight-basis">
              <select id="freight-basis" className="h-9 rounded-md border border-line bg-surface px-2 text-sm" value={value.basis} onChange={(event) => onChange({ ...value, basis: event.target.value as FreightQuote["basis"] })} data-testid="freight-basis">
                {MODE_BASES[value.mode].map((basis) => <option key={basis} value={basis}>{t(`freightBasis_${basis}`)}</option>)}
              </select>
            </Field>
            <Field label={t("freightQuoteDate")} id="freight-date">
              <Input id="freight-date" type="date" value={value.effectiveFrom} onChange={(event) => onChange({ ...value, effectiveFrom: event.target.value })} data-testid="freight-date" />
            </Field>
            <Field label={t("freightRate")} id="freight-rate">
              <Input id="freight-rate" type="text" numeric inputMode="decimal" required value={value.amount} onChange={(event) => onChange({ ...value, amount: event.target.value })} data-testid="freight-rate" />
            </Field>
            <Field label={t("freightCurrency")} id="freight-currency">
              <select id="freight-currency" className="h-9 rounded-md border border-line bg-surface px-2 text-sm" value={value.currency} onChange={(event) => onChange({ ...value, currency: event.target.value })} data-testid="freight-currency">
                {currencies.map((currency) => <option key={currency} value={currency}>{currency}</option>)}
              </select>
            </Field>
            {value.basis === "per_container" ? (
              <>
                <Field label={t("freightContainers")} id="freight-containers"><Input id="freight-containers" type="number" min={1} step={1} value={value.containerCount} onChange={(event) => onChange({ ...value, containerCount: event.target.value })} data-testid="freight-containers" /></Field>
                <Field label={t("freightContainerType")} id="freight-container-type"><select id="freight-container-type" className="h-9 rounded-md border border-line bg-surface px-2 text-sm" value={value.containerType || "40HQ"} onChange={(event) => onChange({ ...value, containerType: event.target.value as FreightQuote["containerType"] })}><option value="20GP">20GP</option><option value="40GP">40GP</option><option value="40HQ">40HQ</option></select></Field>
                <Field label={t("freightUsableCbm")} id="freight-usable-cbm"><Input id="freight-usable-cbm" type="text" numeric inputMode="decimal" value={value.usableCbm} onChange={(event) => onChange({ ...value, usableCbm: event.target.value })} /></Field>
              </>
            ) : null}
            {value.basis === "per_cbm" || value.basis === "per_kg" ? (
              <Field label={value.basis === "per_cbm" ? t("freightMinimumCbm") : t("freightMinimumKg")} id="freight-minimum-units"><Input id="freight-minimum-units" type="text" numeric inputMode="decimal" value={value.minimumUnits} onChange={(event) => onChange({ ...value, minimumUnits: event.target.value })} /></Field>
            ) : null}
            {value.basis === "per_kg" ? (
              <Field label={t("freightVolumetricDivisor")} id="freight-divisor"><Input id="freight-divisor" type="number" min={1000} max={10000} step={500} value={value.volumetricDivisor} onChange={(event) => onChange({ ...value, volumetricDivisor: event.target.value })} data-testid="freight-divisor" /></Field>
            ) : null}
            {value.basis !== "flat" ? <Field label={t("freightMinimumCharge")} id="freight-minimum"><Input id="freight-minimum" type="text" numeric inputMode="decimal" value={value.minimumAmount} onChange={(event) => onChange({ ...value, minimumAmount: event.target.value })} /></Field> : null}
            <Field label={t("freightFixedCharges")} id="freight-fixed"><Input id="freight-fixed" type="text" numeric inputMode="decimal" value={value.fixedAmount} onChange={(event) => onChange({ ...value, fixedAmount: event.target.value })} /></Field>
            <div className="col-span-2"><Field label={t("freightRoute")} id="freight-route"><Input id="freight-route" value={value.origin} maxLength={200} placeholder={t("freightRoutePlaceholder")} onChange={(event) => onChange({ ...value, origin: event.target.value })} /></Field></div>
            <div className="col-span-2 md:col-span-4"><Field label={t("freightNote")} id="freight-note"><Input id="freight-note" value={value.note} maxLength={200} onChange={(event) => onChange({ ...value, note: event.target.value })} /></Field></div>
          </div>
          <Summary metrics={metrics} result={result} />
          {actual ? <p className="rounded-[10px] bg-surface-2 px-3 py-2 text-[12px] text-sub" data-testid="freight-actual">{t("freightActual", { amount: money(actual.amount, actual.currency), count: actual.count })}{actual.incomplete ? ` ${t("freightActualIncomplete")}` : ""}</p> : null}
          {onSave ? (
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" size="sm" disabled={pending || !quote} onClick={onSave} data-testid="freight-save">{t("freightSave")}</Button>
              {message ? <span role={message.kind === "ok" ? "status" : "alert"} className={`text-[12px] ${message.kind === "ok" ? "text-ok" : "text-danger"}`}>{message.text}</span> : null}
            </div>
          ) : null}
          {history && history.length > 0 ? <FreightHistory history={history} /> : null}
        </div>
      )}
    </OrderSection>
  );
}

function FreightHistory({ history }: { history: FreightSnapshot[] }) {
  const t = useTranslations("orders");
  return (
    <details className="rounded-[10px] border border-line" data-testid="freight-history">
      <summary className="min-h-11 cursor-pointer px-3 py-3 text-[12px] font-semibold text-ink">{t("freightHistory", { count: history.length })}</summary>
      <ol className="divide-y divide-line border-t border-line">
        {history.map((snapshot) => (
          <li key={snapshot.id} className="flex flex-col gap-1 px-3 py-3 text-[12px]" data-testid={`freight-snapshot-${snapshot.id}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-semibold text-ink">{snapshot.result.amount === null ? "—" : money(snapshot.result.amount, snapshot.result.currency)}</span>
              <span className="text-faint">{snapshot.createdAt.slice(0, 10)} · v{snapshot.orderVersion}</span>
            </div>
            <p className="text-sub">{t(`freightMode_${snapshot.quote.mode}`)} · {t(`freightBasis_${snapshot.quote.basis}`)} · {money(snapshot.quote.amount, snapshot.quote.currency)} · {snapshot.quote.effectiveFrom}</p>
            <p className="text-faint">{formatCbm(snapshot.metrics.totalCbm)} m³ · {snapshot.metrics.totalWeightKg.toFixed(2)} kg{snapshot.quote.origin ? ` · ${snapshot.quote.origin}` : ""}</p>
          </li>
        ))}
      </ol>
    </details>
  );
}

export function SavedFreightEstimate(props: Omit<Parameters<typeof FreightEstimateEditor>[0], "value" | "onChange" | "onSave" | "pending" | "message"> & {
  orderId: number;
  version: number;
  initial: FreightQuote | null;
}) {
  const { orderId, version, initial, ...editorProps } = props;
  const t = useTranslations("orders");
  const router = useRouter();
  const [value, setValue] = useState<FreightDraft | null>(initial ? freightDraftFromQuote(initial) : null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  function save() {
    if (!value) return;
    const quote = parseFreightDraft(value);
    if (!quote) return;
    setMessage(null);
    startTransition(async () => {
      const result = await saveOrderFreightEstimate(orderId, { version, quote });
      if (result.error) {
        setMessage({ kind: "error", text: t(result.error === "conflict" ? "freightConflict" : "freightSaveFailed") });
        return;
      }
      setMessage({ kind: "ok", text: t("freightSaved") });
      router.refresh();
    });
  }

  return <FreightEstimateEditor {...editorProps} value={value} onChange={(next) => { setValue(next); setMessage(null); }} onSave={save} pending={pending} message={message} />;
}

function Field({ label, id, children }: { label: string; id: string; children: React.ReactNode }) {
  return <div className="flex min-w-0 flex-col gap-1.5"><Label htmlFor={id} className="text-[11px]">{label}</Label>{children}</div>;
}
