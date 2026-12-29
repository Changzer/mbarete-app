"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { FileCheck2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useIsAdmin } from "@/components/role-provider";
import { deletePendingDossierDocument } from "@/lib/actions/dossier";
import { ALL_DOSSIER_ITEMS, FAPIAO_TYPES, type DossierItem, type PendingDossierDocument } from "@/lib/dossier";
import { DOSSIER_DOCUMENT_MAX_MB } from "@/lib/upload-limits";

const ASSIGNABLE_ITEMS = [...new Map(
  ALL_DOSSIER_ITEMS.filter((item) => !item.video).map((item) => [item.key, item]),
).values()];

export function DossierReviewCard({
  orderId,
  document,
  onFiled,
  onRemoved,
}: {
  orderId: number;
  document: PendingDossierDocument;
  onFiled: (document: PendingDossierDocument) => void;
  onRemoved: (id: number) => void;
}) {
  const t = useTranslations("dossier");
  const locale = useLocale();
  const isAdmin = useIsAdmin();
  const [kind, setKind] = useState("");
  const [fapiaoType, setFapiaoType] = useState(document.fapiaoType ?? "special");
  const [pending, setPending] = useState<"assign" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const label = (item: DossierItem) => locale === "zh"
    ? `${item.n}. ${item.zh} ${item.en}`
    : `${item.n}. ${item.en} ${item.zh}`;

  async function assign() {
    if (!kind || pending) return;
    setPending("assign");
    setError(null);
    try {
      const response = await fetch(`/api/orders/${orderId}/dossier-document`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ documentId: document.id, kind, fapiaoType }),
      });
      const data = await response.json().catch(() => null) as { ok?: boolean; error?: string } | null;
      if (!response.ok || data?.ok !== true) {
        setError(response.status === 401 ? "unauthorized" : response.status === 403 ? "forbidden"
          : response.status === 429 ? "rate" : data?.error ?? "server");
        return;
      }
      onFiled(document);
    } catch {
      setError("network");
    } finally {
      setPending(null);
    }
  }

  async function remove() {
    if (pending) return;
    setPending("remove");
    setError(null);
    try {
      await deletePendingDossierDocument(orderId, document.id);
      onRemoved(document.id);
    } catch {
      setError("server");
    } finally {
      setPending(null);
    }
  }

  return (
    <li className="rounded-lg border border-warn bg-surface p-3" data-testid={`dossier-review-${document.id}`} aria-busy={pending !== null}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <a href={document.path} download={document.name} className="min-w-0 break-words text-[12.5px] font-semibold text-ink hover:underline">
          {document.name}
        </a>
        {isAdmin ? (
          <Button type="button" size="sm" variant="ghost" disabled={pending !== null} onClick={remove} data-testid={`dossier-review-remove-${document.id}`}>
            <Trash2 strokeWidth={1.5} />
            {t("remove")}
          </Button>
        ) : null}
      </div>
      <p className="mt-1 text-[11.5px] leading-relaxed text-sub">
        {t("aiSortUnrecognized", { reason: document.reason || t("aiSortUnclear") })}
      </p>
      {document.suggestions.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-sub">{t("aiSortSuggestions")}</span>
          {document.suggestions.map((suggestion) => {
            const item = ASSIGNABLE_ITEMS.find((candidate) => candidate.key === suggestion);
            return item ? (
              <button
                key={suggestion}
                type="button"
                disabled={pending !== null}
                onClick={() => setKind(suggestion)}
                className="rounded-md border border-line bg-action-soft px-2 py-1 text-[11px] text-action-chrome hover:border-action"
                data-testid={`dossier-review-suggestion-${document.id}-${suggestion}`}
              >
                {label(item)}
              </button>
            ) : null;
          })}
        </div>
      ) : null}
      <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
        <div>
          <Label htmlFor={`dossier-review-kind-${document.id}`} className="text-[11px]">{t("aiSortAssignLabel")}</Label>
          <select
            id={`dossier-review-kind-${document.id}`}
            value={kind}
            disabled={pending !== null}
            onChange={(event) => setKind(event.target.value)}
            className="mt-1 h-9 w-full rounded-[10px] border border-line bg-surface px-2 text-[12px] text-ink"
            data-testid={`dossier-review-kind-${document.id}`}
          >
            <option value="">{t("aiSortAssignPlaceholder")}</option>
            {ASSIGNABLE_ITEMS.map((item) => <option key={item.key} value={item.key}>{label(item)}</option>)}
          </select>
        </div>
        <Button type="button" size="sm" disabled={!kind || pending !== null} onClick={assign} data-testid={`dossier-review-submit-${document.id}`}>
          <FileCheck2 strokeWidth={1.5} />
          {pending === "assign" ? t("aiSortAssigning") : t("aiSortAssign")}
        </Button>
      </div>
      {kind === "supplier_invoice" ? (
        <div className="mt-2">
          <Label htmlFor={`dossier-review-fapiao-${document.id}`} className="text-[11px]">{t("fapiaoType")}</Label>
          <select
            id={`dossier-review-fapiao-${document.id}`}
            value={fapiaoType}
            disabled={pending !== null}
            onChange={(event) => setFapiaoType(event.target.value as typeof fapiaoType)}
            className="mt-1 h-9 w-full rounded-[10px] border border-line bg-surface px-2 text-[12px] text-ink md:max-w-md"
            data-testid={`dossier-review-fapiao-${document.id}`}
          >
            {FAPIAO_TYPES.map((type) => <option key={type} value={type}>{t(`fapiao_${type}` as "fapiao_none")}</option>)}
          </select>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-[11px] text-danger">
          {t(`aiSortError_${error}` as "aiSortError_server", { max: 10, mb: DOSSIER_DOCUMENT_MAX_MB })}
        </p>
      ) : null}
    </li>
  );
}
