import { getTranslations } from "next-intl/server";
import { db } from "@/db";
import { orderEvents } from "@/db/schema";
import { eq, desc } from "drizzle-orm";
import { getUserNames } from "@/lib/queries/users";
import type { OrderChange } from "@/lib/order-log";
import { formatCbm } from "@/lib/calculations";
import { OrderSection } from "@/components/orders/order-section";
import {
  History,
  RefreshCw,
  Pencil,
  ArrowRightLeft,
  BanknoteArrowDown,
  BanknoteArrowUp,
  Receipt,
  FileUp,
  FileX,
  PlusCircle,
  Package,
  Ship,
  Building2,
} from "lucide-react";

/**
 * The order's history, rendered from structured events in the reader's
 * language. Events store what happened; every sentence here is composed at
 * render time, so the same log reads correctly in English and Chinese.
 */

type T = Awaited<ReturnType<typeof getTranslations<"orderLog">>>;
type FinT = Awaited<ReturnType<typeof getTranslations<"finance">>>;

function describeChange(change: OrderChange, t: T): string {
  switch (change.code) {
    case "client":
      return t("changeClient", { from: change.from, to: change.to });
    case "client_details":
      return t("changeClientDetails");
    case "commission":
      return t("changeCommission", { from: change.from, to: change.to });
    case "currency":
      return t("changeCurrency", { from: change.from, to: change.to });
    case "notes":
      return t("changeNotes");
    case "bank":
      return t("changeBank", { from: change.from, to: change.to });
    case "line_added":
      return t("changeLineAdded", { sku: change.sku, qty: change.qty });
    case "line_removed":
      return t("changeLineRemoved", { sku: change.sku });
    case "line_qty":
      return t("changeLineQty", { sku: change.sku, from: change.from, to: change.to });
    case "line_price":
      return t("changeLinePrice", {
        sku: change.sku,
        from: change.from.toFixed(2),
        to: change.to.toFixed(2),
      });
    case "line_supplier":
      return t("changeLineSupplier", { sku: change.sku, from: change.from ?? t("supplierNotRecorded"), to: change.to ?? t("supplierNotRecorded") });
    case "line_cost":
      return t("changeLineCost", { sku: change.sku, from: change.from, to: change.to });
    case "line_specs": {
      const bits: string[] = [];
      if (change.cbmTo !== null) {
        bits.push(`CBM ${formatCbm(change.cbmFrom ?? 0)} → ${formatCbm(change.cbmTo)} m³`);
      }
      if (change.kgTo !== null) {
        bits.push(`${(change.kgFrom ?? 0).toFixed(2)} → ${change.kgTo.toFixed(2)} kg`);
      }
      return t("changeLineSpecs", { sku: change.sku, details: bits.join(" · ") });
    }
    case "line_moq":
      return t("changeLineMoq", { sku: change.sku, from: change.from, to: change.to });
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function describe(kind: string, payload: any, t: T, finT: FinT): string {
  switch (kind) {
    case "created":
      return t("created");
    case "refreshed":
      return t("refreshedFromCatalog");
    case "status":
      return t("statusChanged", {
        from: t(`status_${payload.from}` as "status_draft"),
        to: t(`status_${payload.to}` as "status_draft"),
      });
    case "payment_added":
      return payload.direction === "in"
        ? t("paymentInAdded", { amount: Number(payload.amount).toFixed(2), currency: payload.currency })
        : t("paymentOutAdded", { amount: Number(payload.amount).toFixed(2), currency: payload.currency });
    case "payment_allocated":
      return t("paymentAllocated", {
        amount: Number(payload.amount).toFixed(2),
        currency: payload.currency,
        supplier: payload.supplier ?? t("supplierNotRecorded"),
      });
    case "payment_removed":
      return t("paymentRemoved", { amount: Number(payload.amount).toFixed(2), currency: payload.currency });
    case "expense_added":
      return t("expenseAdded", {
        category: finT(`category_${payload.category}` as "category_other"),
        amount: Number(payload.amount).toFixed(2),
        currency: payload.currency,
      });
    case "expense_removed":
      return t("expenseRemoved", {
        category: finT(`category_${payload.category}` as "category_other"),
        amount: Number(payload.amount).toFixed(2),
        currency: payload.currency,
      });
    case "document_added":
      return t("documentAdded", { name: payload.name });
    case "document_removed":
      return t("documentRemoved", { name: payload.name });
    case "dossier": {
      const changes: { field: string; from: string | null; to: string | null }[] = payload.changes ?? [];
      const details = changes
        .map((c) => `${t(`dossier_${c.field}` as "dossier_taxRegime")}: ${c.from ?? "—"} → ${c.to ?? "—"}`)
        .join(" · ");
      return t("dossierUpdated", { details });
    }
    case "packing": {
      const lines: { sku: string; name: string; reset?: true; perCarton: [number, number]; cartons: [number, number] }[] =
        payload.lines ?? [];
      const set = lines
        .filter((l) => !l.reset)
        .map((l) =>
          t("packingLine", {
            name: l.name || l.sku,
            from: l.perCarton[0],
            to: l.perCarton[1],
            cartonsFrom: l.cartons[0],
            cartonsTo: l.cartons[1],
          }),
        );
      const reset = lines.filter((l) => l.reset).map((l) => l.name || l.sku);
      return [
        set.length ? t("packingUpdated", { details: set.join(" · ") }) : "",
        reset.length ? t("packingBackToCatalog", { names: reset.join(", ") }) : "",
      ]
        .filter(Boolean)
        .join(" ");
    }
    case "freight_estimated":
      if (payload.recalculated) return t("freightRecalculated");
      if (payload.amount === null) return t("freightIncomplete");
      return t("freightEstimated", {
        amount: Number(payload.convertedAmount ?? payload.amount).toFixed(2),
        currency: payload.convertedAmount === null ? payload.currency : payload.targetCurrency,
      });
    case "issuer_changed":
      return t("issuerChanged", { from: payload.from, to: payload.to });
    default:
      return kind;
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const ICONS: Record<string, typeof History> = {
  created: PlusCircle,
  edited: Pencil,
  refreshed: RefreshCw,
  status: ArrowRightLeft,
  payment_added: BanknoteArrowDown,
  payment_allocated: ArrowRightLeft,
  payment_removed: BanknoteArrowUp,
  expense_added: Receipt,
  expense_removed: Receipt,
  document_added: FileUp,
  document_removed: FileX,
  dossier: Pencil,
  packing: Package,
  freight_estimated: Ship,
  issuer_changed: Building2,
};

/** SQLite's current_timestamp is UTC without a zone marker; pin it before formatting. */
function formatWhen(sqliteTimestamp: string, locale: string) {
  const date = new Date(sqliteTimestamp.replace(" ", "T") + "Z");
  return date.toLocaleString(locale === "zh" ? "zh-CN" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export async function OrderChangelog({
  companyId,
  orderId,
  locale,
}: {
  companyId: number;
  orderId: number;
  locale: string;
}) {
  const t = await getTranslations("orderLog");
  const finT = await getTranslations("finance");

  const [events, userNames] = await Promise.all([
    db
      .select()
      .from(orderEvents)
      .where(eq(orderEvents.orderId, orderId))
      .orderBy(desc(orderEvents.createdAt), desc(orderEvents.id)),
    getUserNames(companyId),
  ]);

  return (
    <OrderSection
      title={
        <span className="flex items-center gap-2">
          <History className="h-4 w-4 text-action-chrome" />
          {t("title")}
        </span>
      }
      className="mt-4"
      data-testid="section-changelog"
    >
      {events.length === 0 ? (
        <p className="text-xs text-sub">{t("empty")}</p>
      ) : (
        <ol className="relative flex flex-col gap-4 border-l border-line pl-5">
          {events.map((event) => {
            let payload: unknown = {};
            try {
              payload = JSON.parse(event.payload);
            } catch {
              payload = {};
            }
            const Icon = ICONS[event.kind] ?? History;
            const who = event.userId ? userNames.get(event.userId) ?? "—" : "—";
            /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
            const changes: OrderChange[] = (payload as any)?.changes ?? [];

            return (
              <li key={event.id} className="relative text-sm">
                <span className="absolute -left-[27px] top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-surface ring-4 ring-white">
                  <Icon className="h-3.5 w-3.5 text-faint" />
                </span>
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium text-ink">{who}</span>
                  <span className="text-xs text-faint">
                    {formatWhen(event.createdAt, locale)}
                  </span>
                </div>
                <p className="text-sub">
                  {event.kind === "edited" ? t("edited") : describe(event.kind, payload, t, finT)}
                </p>
                {changes.length > 0 ? (
                  <ul className="mt-1 flex flex-col gap-0.5 text-xs text-sub">
                    {changes.map((change, i) => (
                      <li key={i}>· {describeChange(change, t)}</li>
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </OrderSection>
  );
}
