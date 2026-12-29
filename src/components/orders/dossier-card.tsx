"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations, useLocale } from "next-intl";
import { AlertTriangle, CheckCircle2, CircleDashed, Download, FileUp, Sparkles, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useIsAdmin } from "@/components/role-provider";
import { OrderSection } from "@/components/orders/order-section";
import { deleteOrderDocument } from "@/lib/actions/finance";
import { DESTINATION_COUNTRIES, DESTINATION_COUNTRY_CODES } from "@/lib/customs";
import { updateDossierMeta } from "@/lib/actions/dossier";
import { DossierBulkSort } from "@/components/orders/dossier-bulk-sort";
import { DOSSIER_DOCUMENT_MAX_MB, DOSSIER_DOCUMENT_MAX_BYTES } from "@/lib/upload-limits";
import {
  CUSTOMS_REGIMES,
  FAPIAO_TYPES,
  TAX_REGIMES,
  customsRegimeLabel,
  dossierItemsFor,
  type CustomsRegime,
  type DossierStatus,
  type PendingDossierDocument,
  type TaxRegime,
} from "@/lib/dossier";
import type { MarketDeclarationCheck } from "@/lib/customs-pack";

/**
 * The rebate dossier card: the regime and header the accountant needs,
 * then her nineteen rows with a state and an upload each. Everything here
 * is metadata and files about the order; the agreed document is untouched,
 * which is why it stays editable on a confirmed or shipped order.
 */
export type DossierMeta = {
  version: number;
  taxRegime: TaxRegime;
  customsRegime: CustomsRegime;
  marketTransactionNo: string;
  marketAgencyExport: boolean;
  customsDeclarationNo: string;
  exportContractDate: string;
  purchaseContractDate: string;
  warehouseInDate: string;
  exportDate: string;
  portOfLoading: string;
  portOfDestination: string;
  destinationCountry: string;
  goodsOrigin: string;
};

export function DossierCard({
  orderId,
  meta,
  suppliersOrigin,
  otherOrigins,
  status,
  declarationCheck,
  financeOn,
  videoMaxMb,
  aiSort,
  pendingDocuments,
}: {
  orderId: number;
  meta: DossierMeta;
  /** The 境内货源地 the order's suppliers give, carrying the most money; "" when none is known. */
  suppliersOrigin: string;
  /** Other suppliers' origins on the order, each declared on its own lines. */
  otherOrigins: string[];
  status: DossierStatus;
  declarationCheck: MarketDeclarationCheck;
  /** The zip needs the finance module (it carries supplier-side files). */
  financeOn: boolean;
  videoMaxMb: number;
  aiSort: boolean;
  pendingDocuments: PendingDossierDocument[];
}) {
  const t = useTranslations("dossier");
  const locale = useLocale();
  const isAdmin = useIsAdmin();
  const router = useRouter();
  const [form, setForm] = useState<DossierMeta>(meta);
  const [saving, startSave] = useTransition();
  const [saveMsg, setSaveMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const dirty =
    form.customsRegime !== meta.customsRegime ||
    form.marketTransactionNo !== meta.marketTransactionNo ||
    form.marketAgencyExport !== meta.marketAgencyExport ||
    form.taxRegime !== meta.taxRegime ||
    form.customsDeclarationNo !== meta.customsDeclarationNo ||
    form.exportContractDate !== meta.exportContractDate ||
    form.purchaseContractDate !== meta.purchaseContractDate ||
    form.warehouseInDate !== meta.warehouseInDate ||
    form.exportDate !== meta.exportDate ||
    form.portOfLoading !== meta.portOfLoading ||
    form.portOfDestination !== meta.portOfDestination ||
    form.destinationCountry !== meta.destinationCountry ||
    form.goodsOrigin !== meta.goodsOrigin;

  function save() {
    setSaveMsg(null);
    startSave(async () => {
      const result = await updateDossierMeta(orderId, { ...form, version: meta.version });
      if (result.error) {
        const key = (["customsNo", "date", "futureDate", "conflict", "invalid_market_rebate"].includes(result.error)
          ? `error_${result.error}`
          : "error_generic") as "error_generic";
        setSaveMsg({ kind: "error", text: t(key) });
        return;
      }
      setSaveMsg({ kind: "ok", text: t("saved") });
      router.refresh();
    });
  }

  const definitions = dossierItemsFor(form.customsRegime);
  const item6 = status.items.find((item) => item.key === "supplier_invoice");
  const canExport = form.customsRegime !== "undecided" && /^\d{18}$/.test(meta.customsDeclarationNo);
  const set = (field: keyof DossierMeta) => (value: string | boolean) => setForm((f) => ({ ...f, [field]: value }));

  return (
    <OrderSection
      title={t("title")}
      description={t("subtitle")}
      data-testid="dossier-card"
      headerAside={
        <>
          <span
            className={`font-mono text-[12px] tabular-nums ${status.complete ? "text-ok" : "text-sub"}`}
            data-testid="dossier-progress"
          >
            {status.complete
              ? t("complete")
              : t("progress", { uploaded: status.uploaded, total: definitions.length, outstanding: status.outstanding })}
          </span>
          {isAdmin && financeOn ? (
            canExport ? (
              <Button asChild size="sm" variant="outline">
                <a href={`/api/export/dossier?order=${orderId}&locale=${locale}`} data-testid="dossier-download">
                  <Download className="mr-1 h-4 w-4" strokeWidth={1.5} />
                  {t("download")}
                </a>
              </Button>
            ) : (
              <Button size="sm" variant="outline" disabled title={t("downloadDisabled")} data-testid="dossier-download">
                <Download className="mr-1 h-4 w-4" strokeWidth={1.5} />
                {t("download")}
              </Button>
            )
          ) : null}
        </>
      }
    >
      <p className="mb-3 text-xs text-sub">{t("documentHint", { mb: DOSSIER_DOCUMENT_MAX_MB })}</p>

      {/* Header: regime, declaration number, the four dates. */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3" data-testid="dossier-meta">
        <div className="flex flex-col gap-1.5 md:col-span-3">
          <Label htmlFor="customsRegime">{t("customsRegime")}</Label>
          <Select
            value={form.customsRegime}
            onValueChange={(value) => setForm((current) => ({
              ...current,
              customsRegime: value as CustomsRegime,
              taxRegime: value === "1039" ? "exempt" : current.taxRegime,
            }))}
          >
            <SelectTrigger id="customsRegime" data-testid="customs-regime"><SelectValue /></SelectTrigger>
            <SelectContent>
              {CUSTOMS_REGIMES.map((regime) => (
                <SelectItem key={regime} value={regime} data-testid={`customs-regime-${regime}`}>
                  {customsRegimeLabel(regime, locale)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-[11px] text-sub">
            {form.customsRegime === "1039" ? t("marketEligibilityHelp") : t("customsRegimeHelp")}
          </span>
          {meta.customsDeclarationNo && meta.customsRegime !== form.customsRegime ? (
            <span className="rounded-md bg-warn-soft px-3 py-2 text-[11px] text-warn" data-testid="customs-change-warning">
              {t("customsChangeWarning")}
            </span>
          ) : null}
        </div>
        <div className="flex flex-col gap-1.5 md:col-span-3">
          <Label>{t("regime")}</Label>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="radiogroup" aria-label={t("regime")}>
            {TAX_REGIMES.map((r) => (
              <button
                key={r}
                type="button"
                role="radio"
                aria-checked={form.taxRegime === r}
                disabled={form.customsRegime === "1039" && r === "rebate"}
                onClick={() => set("taxRegime")(r)}
                className={`rounded-[10px] border px-3 py-2 text-left transition ${
                  form.taxRegime === r ? "border-action bg-action-soft" : "border-line bg-surface-2 hover:border-line-strong"
                }`}
                data-testid={`regime-${r}`}
              >
                <span className="block text-[13px] font-bold text-ink">{t(`regime_${r}`)}</span>
                <span className="mt-0.5 block text-[11px] leading-snug text-sub">{t(`regimeHelp_${r}`)}</span>
              </button>
            ))}
          </div>
        </div>
        {form.customsRegime === "1039" ? (
          <>
            <TextField
              id="marketTransactionNo"
              label={t("marketTransactionNo")}
              help={t("marketTransactionHelp")}
              placeholder="MKT-2026-000001"
              value={form.marketTransactionNo}
              onChange={set("marketTransactionNo")}
            />
            <label className="flex items-start gap-2 rounded-[10px] border border-line bg-surface-2 p-3 text-[13px] md:col-span-2" data-testid="market-agency">
              <input
                type="checkbox"
                className="mt-1"
                checked={form.marketAgencyExport}
                onChange={(event) => set("marketAgencyExport")(event.target.checked)}
              />
              <span>
                <span className="block font-semibold text-ink">{t("marketAgencyExport")}</span>
                <span className="mt-1 block text-[11px] leading-snug text-sub">{t("marketAgencyHelp")}</span>
              </span>
            </label>
          </>
        ) : null}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="customsNo">{t("customsNo")}</Label>
          <Input
            id="customsNo"
            inputMode="numeric"
            placeholder="310120261234567890"
            value={form.customsDeclarationNo}
            // Pasted with spaces or dashes is fine: only the digits are kept.
            onChange={(e) => set("customsDeclarationNo")(e.target.value.replace(/\D/g, "").slice(0, 18))}
            className="font-mono"
            data-testid="customs-no"
          />
          <span className="text-[11px] text-sub">{t("customsNoHelp")}</span>
        </div>
        <DateField id="exportDate" label={t("exportDate")} help={t("exportDateHelp")} value={form.exportDate} onChange={set("exportDate")} />
        <DateField id="exportContractDate" label={t("exportContractDate")} value={form.exportContractDate} onChange={set("exportContractDate")} />
        <DateField id="purchaseContractDate" label={t("purchaseContractDate")} value={form.purchaseContractDate} onChange={set("purchaseContractDate")} />
        <DateField id="warehouseInDate" label={t("warehouseInDate")} value={form.warehouseInDate} onChange={set("warehouseInDate")} />

        {/* Shipment: what the customs pack prints in the contract and the 报关单. */}
        <p className="mt-1 font-mono text-[10.5px] font-bold uppercase tracking-[0.1em] text-sub md:col-span-3">{t("shipment")}</p>
        <TextField id="portOfLoading" label={t("portOfLoading")} placeholder="Ningbo, CN" value={form.portOfLoading} onChange={set("portOfLoading")} />
        <TextField id="portOfDestination" label={t("portOfDestination")} placeholder="Montevideo, UY" value={form.portOfDestination} onChange={set("portOfDestination")} />
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="destinationCountry">{t("destinationCountry")}</Label>
          <Select value={form.destinationCountry || "none"} onValueChange={(v) => set("destinationCountry")(v === "none" ? "" : v)}>
            <SelectTrigger id="destinationCountry" data-testid="destinationCountry">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{t("destinationCountryNone")}</SelectItem>
              {DESTINATION_COUNTRY_CODES.map((code) => (
                <SelectItem key={code} value={code}>
                  {locale === "zh" ? DESTINATION_COUNTRIES[code].zh : DESTINATION_COUNTRIES[code].en}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <TextField
          id="goodsOrigin"
          label={t("goodsOrigin")}
          help={
            suppliersOrigin
              ? `${t("goodsOriginFromSuppliers", { origin: suppliersOrigin })}${otherOrigins.length ? ` ${t("goodsOriginOthers", { others: otherOrigins.join("、") })}` : ""}`
              : t("goodsOriginHelp")
          }
          placeholder={suppliersOrigin || "浙江省义乌市"}
          value={form.goodsOrigin}
          onChange={set("goodsOrigin")}
        />
        <div className="flex items-end gap-2">
          <Button type="button" size="sm" onClick={save} disabled={!dirty || saving} data-testid="dossier-save">
            {t("save")}
          </Button>
          {saveMsg ? (
            <span className={`text-xs ${saveMsg.kind === "ok" ? "text-ok" : "text-danger"}`} data-testid="dossier-save-msg">
              {saveMsg.text}
            </span>
          ) : null}
        </div>
      </div>

      {/* Banners: the decision, the clock, the fapiao risk, the deadlines. */}
      <div className="mt-3 flex flex-col gap-2">
        {form.customsRegime === "undecided" ? (
          <p className="rounded-md bg-warn-soft px-3 py-2 text-xs text-warn" data-testid="dossier-banner-customs-undecided">
            {t("bannerCustomsUndecided")}
          </p>
        ) : null}
        {form.customsRegime !== "1039" && meta.taxRegime === "undecided" ? (
          <p
            className={`rounded-md px-3 py-2 text-xs ${status.undecidedWithExportDate ? "bg-danger-soft text-danger" : "bg-warn-soft text-warn"}`}
            data-testid="dossier-banner-undecided"
          >
            {status.undecidedWithExportDate && status.deadlines.declareDeadline
              ? t("bannerUndecidedClock", { deadline: status.deadlines.declareDeadline })
              : t("bannerUndecided")}
          </p>
        ) : null}
        {item6?.status === "risk" ? (
          <p className="rounded-md bg-danger-soft px-3 py-2 text-xs text-danger" data-testid="dossier-banner-risk">
            {t("bannerRisk")}
          </p>
        ) : null}
        {form.customsRegime !== "1039" && status.deadlines.declareDeadline ? (
          <div className="flex flex-wrap gap-2 text-[11px]" data-testid="dossier-deadlines">
            {meta.taxRegime === "rebate" && status.deadlines.fxDeadline ? (
              <Badge variant="warning">{t("fxDeadline", { date: status.deadlines.fxDeadline })}</Badge>
            ) : null}
            <Badge variant="secondary">{t("declareDeadline", { date: status.deadlines.declareDeadline })}</Badge>
            <span className="self-center text-sub">{t("retention")}</span>
          </div>
        ) : null}
        {form.customsRegime === "1039" && status.marketFilingMonth ? (
          <p className="rounded-md bg-action-soft px-3 py-2 text-xs text-action-chrome" data-testid="market-filing-month">
            {t("marketFilingMonth", { month: status.marketFilingMonth })}
          </p>
        ) : null}
        {form.customsRegime === "1039" ? (
          <p
            className={`rounded-md px-3 py-2 text-xs ${declarationCheck.exceeds ? "bg-danger-soft text-danger" : declarationCheck.unverifiable ? "bg-warn-soft text-warn" : "bg-ok-soft text-ok"}`}
            data-testid="market-ceiling"
          >
            {declarationCheck.exceeds
              ? t("marketCeilingExceeded", { amount: declarationCheck.usdAmount?.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) ?? "—" })
              : declarationCheck.unverifiable
                ? t("marketCeilingUnknown")
                : t("marketCeilingOk", { amount: declarationCheck.usdAmount?.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) ?? "—" })}
          </p>
        ) : null}
      </div>

      {aiSort || pendingDocuments.length > 0 ? (
        <DossierBulkSort orderId={orderId} aiEnabled={aiSort} initialPending={pendingDocuments} />
      ) : null}

      {form.customsRegime === "1039" ? (
        <p className="mt-4 rounded-md bg-surface-2 px-3 py-2 text-[11.5px] leading-relaxed text-sub" data-testid="market-pack-label">
          {t("marketPackLabel")}
        </p>
      ) : null}
      <ul className="mt-4 flex flex-col divide-y divide-line" data-testid="dossier-items">
        {definitions.map((def) => {
          const st = status.items.find((item) => item.key === def.key) ?? {
            n: def.n,
            key: def.key,
            status: def.optional ? "not_applicable" as const : "missing" as const,
            files: [],
          };
          return (
            <li key={def.key} className="flex flex-col gap-2 py-2.5 md:flex-row md:items-start md:gap-3" data-testid={`dossier-item-${def.n}`}>
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <span className="mt-0.5 w-6 shrink-0 font-mono text-[11px] text-faint">{String(def.n).padStart(2, "0")}</span>
                <StatusIcon status={st.status} />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[13.5px] font-bold text-ink">{def.zh}</span>
                    <span className="text-[12px] text-sub">{def.en}</span>
                    <Badge variant="secondary">{t(`responsible_${def.responsible}`)}</Badge>
                    <span
                      className={`text-[11px] ${st.status === "risk" ? "font-semibold text-danger" : st.status === "missing" ? "text-warn" : "text-sub"}`}
                      data-testid={`dossier-status-${def.n}`}
                    >
                      {t(`status_${st.status}`)}
                    </span>
                  </div>
                  {def.auto && st.status === "auto" ? <p className="text-[11px] text-sub">{t("proformaAuto")}</p> : null}
                  {st.warning ? (
                    <p className={`mt-0.5 text-[11.5px] ${st.status === "risk" ? "text-danger" : "text-warn"}`} data-testid={`dossier-warning-${def.n}`}>
                      {t(`warning_${st.warning}`)}
                    </p>
                  ) : null}
                  {st.files.length > 0 ? (
                    <ul className="mt-1 flex flex-col gap-0.5">
                      {st.files.map((f) => (
                        <li key={f.id} className="flex items-center gap-2 text-[12px]">
                          <a href={f.path} download={f.originalName} className="min-w-0 truncate text-ink hover:underline">
                            {f.originalName}
                          </a>
                          {f.fapiaoType ? <span className="text-faint">{t(`fapiao_${f.fapiaoType}` as "fapiao_none")}</span> : null}
                          {isAdmin ? (
                            <button
                              type="button"
                              className="text-[11px] text-faint hover:text-danger"
                              onClick={async () => {
                                await deleteOrderDocument(orderId, f.id);
                                router.refresh();
                              }}
                            >
                              {t("remove")}
                            </button>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              </div>
              <div className="md:w-72 md:shrink-0">
                {def.video ? (
                  <VideoUpload orderId={orderId} maxMb={videoMaxMb} onDone={() => router.refresh()} />
                ) : (
                  <ItemUpload orderId={orderId} kind={def.key} withFapiao={def.key === "supplier_invoice"} onDone={() => router.refresh()} />
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </OrderSection>
  );
}

function TextField({
  id,
  label,
  help,
  placeholder,
  value,
  onChange,
}: {
  id: string;
  label: string;
  help?: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} value={value} placeholder={placeholder} maxLength={120} onChange={(e) => onChange(e.target.value)} data-testid={id} />
      {help ? <span className="text-[11px] text-sub">{help}</span> : null}
    </div>
  );
}

function DateField({
  id,
  label,
  help,
  value,
  onChange,
}: {
  id: string;
  label: string;
  help?: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type="date" value={value} onChange={(e) => onChange(e.target.value)} data-testid={id} />
      {help ? <span className="text-[11px] text-sub">{help}</span> : null}
    </div>
  );
}

function StatusIcon({ status }: { status: DossierStatus["items"][number]["status"] }) {
  const cls = "mt-0.5 h-4 w-4 shrink-0";
  switch (status) {
    case "uploaded":
      return <CheckCircle2 className={`${cls} text-ok`} strokeWidth={2} />;
    case "auto":
      return <Sparkles className={`${cls} text-ok`} strokeWidth={1.5} />;
    case "risk":
      return <AlertTriangle className={`${cls} text-danger`} strokeWidth={2} />;
    case "missing":
      return <XCircle className={`${cls} text-warn`} strokeWidth={1.5} />;
    default:
      return <CircleDashed className={`${cls} text-faint`} strokeWidth={1.5} />;
  }
}

function ItemUpload({
  orderId,
  kind,
  withFapiao,
  onDone,
}: {
  orderId: number;
  kind: string;
  withFapiao: boolean;
  onDone: () => void;
}) {
  const t = useTranslations("dossier");
  const formRef = useRef<HTMLFormElement>(null);
  const [fapiao, setFapiao] = useState<string>("special");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const body = new FormData(event.currentTarget);
    const file = body.get("file");
    if (!(file instanceof File) || !file.size) return;
    setError(null);
    if (file.size > DOSSIER_DOCUMENT_MAX_BYTES) {
      setError("size");
      return;
    }
    setPending(true);
    try {
      const res = await fetch(`/api/orders/${orderId}/dossier-document`, { method: "POST", body });
      const data = await res.json().catch(() => null) as { ok?: boolean; error?: string } | null;
      if (!res.ok || data?.ok !== true) {
        const known = ["file", "storageFull", "invalid", "notFound", "size", "rate", "unauthorized", "forbidden"];
        setError(res.status === 413 ? "size" : res.status === 429 ? "rate"
          : known.includes(data?.error ?? "") ? data!.error! : "server");
        return;
      }
      // Only confirmed success clears the native picker. React form actions
      // reset it even when an action returns an error, losing the retry file.
      formRef.current?.reset();
      onDone();
    } catch {
      setError("network");
    } finally {
      setPending(false);
    }
  }
  return (
    <form ref={formRef} onSubmit={submit} className="flex flex-col gap-1.5" data-testid={`dossier-upload-${kind}`} aria-busy={pending}>
      <input type="hidden" name="kind" value={kind} />
      {withFapiao ? (
        <>
          <input type="hidden" name="fapiaoType" value={fapiao} />
          <Select value={fapiao} onValueChange={setFapiao} disabled={pending}>
            <SelectTrigger className="h-8 text-xs" aria-label={t("fapiaoType")} data-testid="fapiao-type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FAPIAO_TYPES.map((f) => (
                <SelectItem key={f} value={f}>
                  {t(`fapiao_${f}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </>
      ) : null}
      <div className="flex items-center gap-1.5">
        <input
          type="file"
          name="file"
          required
          disabled={pending}
          aria-label={t("chooseDocument")}
          onChange={(event) => setError((event.target.files?.[0]?.size ?? 0) > DOSSIER_DOCUMENT_MAX_BYTES ? "size" : null)}
          accept=".pdf,.xlsx,.xls,.docx,image/png,image/jpeg,image/webp"
          className="min-w-0 flex-1 text-[11px] text-sub file:mr-2 file:rounded-md file:border file:border-line file:bg-surface-2 file:px-2 file:py-1 file:text-[11px] file:text-ink"
        />
        <Button type="submit" size="sm" variant="outline" disabled={pending}>
          <FileUp className="mr-1 h-3.5 w-3.5" strokeWidth={1.5} />
          {pending ? t("uploading") : t("upload")}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-[11px] text-danger">{t(`uploadError_${error}` as "uploadError_invalid", { mb: DOSSIER_DOCUMENT_MAX_MB })}</p>
      ) : null}
    </form>
  );
}

function VideoUpload({ orderId, maxMb, onDone }: { orderId: number; maxMb: number; onDone: () => void }) {
  const t = useTranslations("dossier");
  const inputRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const file = inputRef.current?.files?.[0];
    if (!file) return;
    setError(null);
    if (file.size > maxMb * 1024 * 1024) {
      setError("size");
      return;
    }
    setPending(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const res = await fetch(`/api/orders/${orderId}/dossier-video`, { method: "POST", body });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(res.status === 413 ? "size" : res.status === 429 ? "rate" : (data.error ?? "invalid"));
        return;
      }
      if (inputRef.current) inputRef.current.value = "";
      onDone();
    } catch {
      setError("invalid");
    } finally {
      setPending(false);
    }
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-1.5" data-testid="dossier-upload-loading_video">
      <div className="flex items-center gap-1.5">
        <input
          ref={inputRef}
          type="file"
          required
          accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
          className="min-w-0 flex-1 text-[11px] text-sub file:mr-2 file:rounded-md file:border file:border-line file:bg-surface-2 file:px-2 file:py-1 file:text-[11px] file:text-ink"
        />
        <Button type="submit" size="sm" variant="outline" disabled={pending}>
          <FileUp className="mr-1 h-3.5 w-3.5" strokeWidth={1.5} />
          {pending ? t("uploading") : t("upload")}
        </Button>
      </div>
      <span className="text-[11px] text-sub">{t("videoHint", { mb: maxMb })}</span>
      {error ? <p className="text-[11px] text-danger">{t(`uploadError_${error}` as "uploadError_invalid", { mb: maxMb })}</p> : null}
    </form>
  );
}
