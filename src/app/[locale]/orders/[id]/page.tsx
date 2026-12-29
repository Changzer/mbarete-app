import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getOrderView } from "@/lib/queries/order-view";
import { getProducts } from "@/lib/queries/catalog";
import { getOrderFinanceRows, parseRatesSnapshot, getExchangeRates } from "@/lib/queries/orders";
import { getUserNames } from "@/lib/queries/users";
import { getBankAccounts, getCompanyProfile } from "@/lib/queries/settings";
import { getLatestCompanyFreightQuotes, getOrderFreightHistory } from "@/lib/queries/freight";
import { SavedFreightEstimate } from "@/components/orders/freight-estimate";
import { shipmentMetrics } from "@/lib/freight-estimate";
import type { Locale } from "@/i18n/routing";
import { computeOrderFinanceView, convert, formatCbm, roundMoney, UnknownCurrencyError } from "@/lib/calculations";
import { computeSupplierBalances } from "@/lib/supplier-balances";
import { isTailongAccount } from "@/lib/operating-cash";
import { groupBySupplier } from "@/lib/order-groups";
import { compareNames } from "@/lib/name-order";
import { computeDossierStatus, DOSSIER_KINDS, type TaxRegime } from "@/lib/dossier";
import { DossierCard } from "@/components/orders/dossier-card";
import { visionProvider } from "@/lib/vision";
import { DOSSIER_VIDEO_MAX_MB } from "@/lib/uploads";
import { pickReportCurrency, resolveFunctionalCurrency } from "@/lib/functional-currency";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { OrderStatusActions } from "@/components/orders/order-status-actions";
import { CatalogRefresh } from "@/components/orders/catalog-refresh";
import { OrderActionsSheet } from "@/components/orders/order-actions-sheet";
import { OrderFinance, OrderDocumentsCard } from "@/components/orders/order-finance";
import { OrderResult } from "@/components/orders/order-result";
import { OrderChangelog } from "@/components/orders/order-changelog";
import { OrderNotesCard } from "@/components/orders/order-notes-card";
import { ProformaBankSelect } from "@/components/orders/proforma-bank-select";
import { OrderExportButtons } from "@/components/orders/order-export-buttons";
import { PackingCard } from "@/components/orders/packing-card";
import { LabelsCard } from "@/components/orders/labels-card";
import { orderClientConsignee } from "@/lib/label-details";
import { getDossierReviewDocuments, lastLabelWarehouse } from "@/lib/queries/orders";
import { requireUser, requireModulePage, getCompanyModules } from "@/lib/authz";
import { getSupplierOrigins } from "@/lib/queries/contacts";
import { checkMarketDeclarationValue, mainGoodsOrigin } from "@/lib/customs-pack";

const STATUS_VARIANT = {
  draft: "secondary",
  confirmed: "default",
  shipped: "success",
  cancelled: "destructive",
} as const;

export default async function OrderDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; locale: string }>;
  searchParams: Promise<{ result?: string }>;
}) {
  const _mbUser = await requireUser();
  const { companyId } = _mbUser;
  await requireModulePage(_mbUser, "orders");
  const { id, locale } = await params;
  const t = await getTranslations("orders");
  const catalogT = await getTranslations("catalog");
  const proformaT = await getTranslations("proforma");
  const followupT = await getTranslations("followup");

  const [view, userNames, finance, freightHistory, freightQuotes, reviewDocuments, { result: requestedResult }] =
    await Promise.all([
      getOrderView(companyId, Number(id), locale as Locale),
      getUserNames(companyId),
      getOrderFinanceRows(Number(id)),
      getOrderFreightHistory(companyId, Number(id)),
      getLatestCompanyFreightQuotes(companyId),
      getDossierReviewDocuments(companyId, Number(id)),
      searchParams,
    ]);
  if (!view) notFound();
  const { order, client, rows, targets, totals, effectiveRates } = view;
  const [bankAccounts, profile] = await Promise.all([
    getBankAccounts(companyId, order.legalEntityId),
    getCompanyProfile(companyId, order.legalEntityId),
  ]);
  // China's export code per product on the order, for the customs pack's warning.
  const cnCodeByProduct = new Map(
    (await getProducts(companyId)).filter((p) => rows.some((r) => r.productId === p.id)).map((p) => [p.id, p.cnHsCode]),
  );
  // Where the goods come from, by supplier: the customs pack declares each
  // line's, and the order's own field is only needed to overrule them.
  const supplierOrigins = await getSupplierOrigins(companyId, rows.flatMap((r) => (r.supplierId ? [r.supplierId] : [])));
  const originLines = rows.map((r) => ({ goodsOrigin: (r.supplierId && supplierOrigins.get(r.supplierId)) || "", amount: r.sellTotal }));
  const suppliersOrigin = mainGoodsOrigin(originLines);
  const otherOrigins = [...new Set(originLines.map((l) => l.goodsOrigin).filter((o) => o && o !== suppliersOrigin))];
  // Lines under the supplier they come from, so a mixed order reads booth
  // by booth, suppliers and lines alphabetically. Recorded supplier names
  // survive later contact edits/deletion.
  const groups = groupBySupplier(rows, compareNames(locale)).map((g) => ({
    ...g,
    label: g.supplierName ?? catalogT("supplierUnknown"),
  }));

  const merchandiseAmount = roundMoney(rows.reduce((sum, row) => {
    if (row.sellCurrency === order.displayCurrency) return sum + roundMoney(row.sellTotal);
    try {
      return sum + roundMoney(convert(row.sellTotal, row.sellCurrency, order.displayCurrency, effectiveRates));
    } catch (error) {
      if (error instanceof UnknownCurrencyError) return sum + roundMoney(row.sellTotal);
      throw error;
    }
  }, 0));
  const declarationCheck = checkMarketDeclarationValue(
    { currency: order.displayCurrency, totals: { amount: merchandiseAmount } },
    effectiveRates,
  );

  // The rebate dossier: the accountant's checklist judged on this order's
  // documents. The zip itself is admin + finance, like the accountant pack.
  const dossierStatus = computeDossierStatus(
    {
      customsRegime: order.customsRegime,
      taxRegime: order.taxRegime as TaxRegime,
      exportDate: order.exportDate ?? null,
      hasLines: rows.length > 0,
      marketTransactionNo: order.marketTransactionNo,
      marketAgencyExport: order.marketAgencyExport,
    },
    finance.documents
      .filter((d) => DOSSIER_KINDS.includes(d.kind))
      .map((d) => ({
        id: d.id,
        kind: d.kind,
        fapiaoType: d.fapiaoType,
        originalName: d.originalName,
        path: d.path,
        sizeBytes: d.sizeBytes,
      })),
  );
  const modules = await getCompanyModules(companyId);

  // The money position: what the client is billed against what the supplier
  // charges, then every recorded movement on top. Each side reads in its own
  // currency; the bottom line in the reader's pick, the company's functional
  // currency by default.
  const quote = order.displayCurrency;
  const supplierCurrency = rows[0]?.currencySnapshot ?? order.secondaryCurrency;
  const resultCurrency = pickReportCurrency(
    requestedResult,
    resolveFunctionalCurrency(profile.functionalCurrency, effectiveRates),
    effectiveRates,
  );
  const fin = computeOrderFinanceView(
    {
      expectedRevenue: totals.grandTotal[quote] ?? 0,
      expectedCost: totals.cost[quote] ?? 0,
      paymentsIn: finance.payments
        .filter((p) => p.direction === "in")
        .map((p) => ({ ...p, rates: parseRatesSnapshot(p.ratesSnapshot) })),
      paymentsOut: finance.payments
        .filter((p) => p.direction === "out")
        .map((p) => ({ ...p, rates: parseRatesSnapshot(p.ratesSnapshot) })),
      expenses: finance.expenses.map((e) => ({
        ...e,
        rates: parseRatesSnapshot(e.ratesSnapshot),
      })),
    },
    { quote, supplier: supplierCurrency, result: resultCurrency },
    effectiveRates,
  );
  const supplierOptions = [...new Map(
    rows
      .filter((row) => row.supplierId !== null && row.supplierName)
      .map((row) => [row.supplierId, { id: row.supplierId as number, name: row.supplierName as string }]),
  ).values()];
  const supplierBalances = computeSupplierBalances(
    rows.map((row) => ({
      supplierId: row.supplierId,
      supplierName: row.supplierName,
      lineTotal: row.lineTotal,
      currency: row.currencySnapshot,
    })),
    finance.payments
      .filter((payment) => payment.direction === "out")
      .map((payment) => ({
        supplierId: payment.supplierId,
        amount: payment.amount,
        currency: payment.currency,
        rates: parseRatesSnapshot(payment.ratesSnapshot),
      })),
    effectiveRates,
    Object.fromEntries(supplierOptions.map((supplier) => [supplier.id, supplier.name])),
  );
  const resultCurrencies = Object.keys(effectiveRates).sort();
  const liveRates = await getExchangeRates(companyId);
  const freightMetrics = shipmentMetrics(rows.map((row) => ({
    quantity: row.quantity,
    cartons: row.cartons ?? 0,
    cbm: row.lineCbm,
    weightKg: row.lineWeightKg,
    hasVolume: row.lineCbm > 0 && (row.perCarton <= 0 || row.cartonCbm > 0),
    hasWeight: row.lineWeightKg > 0 && (row.perCarton <= 0 || row.cartonWeightKg > 0),
  })));
  const actualFreightRows = finance.expenses.filter((expense) => expense.category === "freight");
  let actualFreightIncomplete = false;
  const actualFreightAmount = roundMoney(actualFreightRows.reduce((sum, expense) => {
    try {
      return sum + convert(expense.amount, expense.currency, quote, { ...effectiveRates, ...parseRatesSnapshot(expense.ratesSnapshot) });
    } catch (error) {
      if (error instanceof UnknownCurrencyError) {
        actualFreightIncomplete = true;
        return sum;
      }
      throw error;
    }
  }, 0));

  // Lines whose product had no measurements when the order was saved.
  const hasUnmeasured = rows.some((r) => r.lineCbm <= 0 || r.lineWeightKg <= 0);

  return (
    <div className="mx-auto max-w-4xl px-4 py-6">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[23px] font-extrabold tracking-tight text-ink">{order.orderNumber}</h1>
          <p className="text-sm text-sub">{client?.companyName}</p>
          <p
            className="mt-1 text-xs text-sub"
            data-testid="order-attribution"
          >
            {t("filedBy")}: {userNames.get(order.createdBy) ?? t("unknownUser")}
            {order.updatedBy && order.updatedBy !== order.createdBy
              ? ` · ${t("updatedBy")}: ${userNames.get(order.updatedBy) ?? t("unknownUser")}`
              : ""}
          </p>
        </div>
        <Badge variant={STATUS_VARIANT[order.status]}>
          {t(`status${order.status.charAt(0).toUpperCase()}${order.status.slice(1)}` as "statusDraft")}
        </Badge>
      </div>

      {/* One button on a phone, a grouped toolbar row on a desk. */}
      <div className="mb-6">
        <OrderActionsSheet
          status={t(
            `status${order.status.charAt(0).toUpperCase()}${order.status.slice(1)}` as "statusDraft",
          )}
        >
          {/* Row one: the workflow — status moves and the catalog utility. */}
          <div className="flex flex-col gap-2 lg:flex-row lg:flex-wrap lg:items-center lg:gap-x-3 lg:gap-y-2">
            <OrderStatusActions orderId={order.id} status={order.status} version={order.version} />
            {order.status === "draft" || order.status === "confirmed" ? (
              <>
                <span aria-hidden className="hidden w-px self-stretch bg-line lg:block" />
                <CatalogRefresh orderId={order.id} />
              </>
            ) : null}
            {order.status === "confirmed" || order.status === "shipped" ? (
              <Button asChild variant="ghost" size="sm" className="lg:ml-auto">
                <Link href={`/followup?order=${order.id}`} data-testid="order-followup-link">
                  {followupT("openInFollowup")}
                </Link>
              </Button>
            ) : null}
          </div>
          {/* Row two: the documents, with the bank setting at the far end. */}
          <div className="flex flex-col gap-2 lg:flex-row lg:flex-wrap lg:items-center lg:gap-x-2 lg:gap-y-2 lg:border-t lg:border-line lg:pt-2.5">
            <Button asChild variant="outline" size="sm">
              <Link href={`/orders/${order.id}/proforma`}>{proformaT("open")}</Link>
            </Button>
            <OrderExportButtons
              orderId={order.id}
              sellMissingCount={rows.filter((r) => r.sellMissing).length}
              customs={
                order.status === "confirmed" || order.status === "shipped"
                  ? {
                      missingCodes: rows.filter((r) => !/^\d{10}$/.test(cnCodeByProduct.get(r.productId) ?? "")).length,
                      missingShipment: [order.portOfLoading, order.portOfDestination, order.destinationCountry, order.goodsOrigin || suppliersOrigin, order.exportDate ?? ""]
                        .filter((v) => !v).length,
                      blockedReason: order.customsRegime === "undecided"
                        ? "customs_regime_undecided"
                        : order.customsRegime === "1039" && declarationCheck.exceeds
                          ? "market_value_exceeded"
                          : order.customsRegime === "1039" && declarationCheck.unverifiable
                            ? "market_value_unverifiable"
                            : undefined,
                    }
                  : null
              }
            />
            <div className="lg:ml-auto">
              <ProformaBankSelect
                orderId={order.id}
                accounts={bankAccounts.map((a) => ({
                  id: a.id,
                  label: a.label,
                  currency: a.currency,
                  isDefault: a.isDefault,
                }))}
                selectedId={order.bankAccountId}
              />
            </div>
          </div>
        </OrderActionsSheet>
      </div>

      {/* A phone reads the lines as cards: six columns of frozen figures do
          not survive 360px, and the figures are the point of this page. */}
      <ul className="flex flex-col gap-2 lg:hidden" data-testid="order-line-rows">
        {groups.map((g) => (
          <li key={g.supplierId ?? "none"} className="flex flex-col gap-2" data-testid={`supplier-group-${g.supplierId ?? "none"}`}>
            <p className="mt-1 flex items-baseline gap-2 px-1 font-mono text-[11px] font-medium tracking-[0.12em] text-sub">
              <span className="uppercase">{g.label}</span>
              <span className="text-faint">· {g.rows.length}</span>
            </p>
            <ul className="flex flex-col gap-2">
        {g.rows.map((r) => (
          <li key={r.id} className="flex flex-col gap-1.5 rounded-[12px] border border-line bg-surface p-3">
            <div className="flex items-start justify-between gap-2">
              <span className="min-w-0 flex-1 text-[13.5px] font-bold text-ink">{r.name}</span>
              <span className="shrink-0 font-mono text-[13.5px] font-semibold tabular-nums text-ink">
                {r.sellTotal.toFixed(2)} {r.sellCurrency}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-sub">
              <span>
                {t("quantity")} {r.quantity}
              </span>
              <span>
                {r.cartons !== null ? `${r.cartons} × ${r.perCarton}` : "—"}
              </span>
              <span>
                {r.unitPriceSnapshot.toFixed(2)} {r.currencySnapshot} → {r.sellPrice.toFixed(2)} {r.sellCurrency}
              </span>
            </div>
            {r.below ? (
              <Badge variant="warning" className="w-fit">
                {t("moqWarning", { moq: r.moqSnapshot })}
              </Badge>
            ) : null}
          </li>
        ))}
            </ul>
          </li>
        ))}
      </ul>

      <div className="hidden overflow-x-auto rounded-[12px] border border-line bg-surface lg:block">
        <table className="w-full text-sm">
          <thead className="border-b border-line bg-surface-2 text-left text-sub">
            <tr>
              <th className="px-4 py-2 font-medium">{catalogT("title")}</th>
              <th className="px-4 py-2 font-medium">{t("quantity")}</th>
              <th className="px-4 py-2 font-medium">{t("totalCartons")}</th>
              <th className="px-4 py-2 font-medium">{t("unitCost")}</th>
              <th className="px-4 py-2 font-medium">{t("unitPrice")}</th>
              <th className="px-4 py-2 font-medium">{t("lineTotal")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {groups.map((g) => [
              <tr key={`group-${g.supplierId ?? "none"}`} className="bg-surface-2/60" data-testid={`supplier-group-${g.supplierId ?? "none"}`}>
                <td colSpan={6} className="px-4 py-1.5 font-mono text-[11px] font-medium tracking-[0.12em] text-sub">
                  <span className="uppercase">{g.label}</span>
                  <span className="ml-2 text-faint">· {g.rows.length}</span>
                </td>
              </tr>,
              ...g.rows.map((r) => (
              <tr key={r.id}>
                <td className="px-4 py-2 text-ink">{r.name}</td>
                <td className="px-4 py-2 text-ink">
                  {r.quantity}
                  {r.below ? (
                    <Badge variant="warning" className="ml-2">
                      {t("moqWarning", { moq: r.moqSnapshot })}
                    </Badge>
                  ) : null}
                </td>
                <td className="px-4 py-2 text-ink">
                  {r.cartons !== null ? `${r.cartons} × ${r.perCarton}` : "—"}
                </td>
                <td className="px-4 py-2 text-sub">
                  {r.unitPriceSnapshot.toFixed(2)} {r.currencySnapshot}
                </td>
                <td className="px-4 py-2 text-ink">
                  {r.sellPrice.toFixed(2)} {r.sellCurrency}
                </td>
                <td className="px-4 py-2 text-ink">
                  {r.sellTotal.toFixed(2)} {r.sellCurrency}
                </td>
              </tr>
              )),
            ])}
          </tbody>
        </table>
      </div>

      {/* Documents and the money summary share one row — neither is an
          island with half the page empty beside it. */}
      <div className="mt-4 grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
      <OrderDocumentsCard orderId={order.id} documents={finance.documents.filter((document) => !document.aiReview)} />
      <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4 text-sm">
        {totals.missingRates.length > 0 ? (
          <p className="rounded-md bg-warn-soft px-3 py-2 text-xs text-warn">
            {t("missingRate", { codes: totals.missingRates.join(", ") })}
          </p>
        ) : null}

        <div className="flex flex-col gap-1">
          <span className="text-sub">{t("goodsSubtotal")}</span>
          {targets.map((code) => (
            <div key={code} className="flex justify-between">
              <span className="font-mono text-[11px] text-faint">{code}</span>
              <span className="font-mono tabular-nums text-ink">
                {totals.goods[code].toFixed(2)}
              </span>
            </div>
          ))}
        </div>

        {order.commissionPct > 0 ? (
          <div className="flex flex-col gap-1">
            <span className="text-sub">
              {t("commissionAmount")} ({order.commissionPct}%)
            </span>
            {targets.map((code) => (
              <div key={code} className="flex justify-between">
                <span className="font-mono text-[11px] text-faint">{code}</span>
                <span className="text-ink">
                  {totals.commission[code].toFixed(2)}
                </span>
              </div>
            ))}
          </div>
        ) : null}

        <div className="flex flex-col gap-1 border-t border-line pt-2">
          <span className="text-sub">{t("grandTotal")}</span>
          {targets.map((code) => (
            <div key={code} className="flex justify-between">
              <span className="font-mono text-[11px] text-faint">{code}</span>
              <span className="font-semibold text-ink">
                {totals.grandTotal[code].toFixed(2)}
              </span>
            </div>
          ))}
        </div>
        <div className="flex justify-between">
          <span className="text-sub">{t("totalCartons")}</span>
          <span className="font-semibold text-ink">
            {Number.isInteger(totals.totalCartons)
              ? totals.totalCartons
              : totals.totalCartons.toFixed(2)}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-sub">{t("totalCbm")}</span>
          <span className="font-semibold text-ink">{formatCbm(totals.totalCbm)} m³</span>
        </div>
        <div className="flex justify-between">
          <span className="text-sub">{t("totalWeight")}</span>
          <span className="font-semibold text-ink">{totals.totalWeightKg.toFixed(2)} kg</span>
        </div>
        {hasUnmeasured ? (
          <p
            className="mt-2 rounded-md border bg-warn-soft px-2 py-1.5 text-xs text-warn"
            data-testid="order-unmeasured-note"
          >
            {t("unmeasuredIncluded")}
          </p>
        ) : null}
      </div>
      </div>

      {/* What the proforma says under the totals; editable here on any
          status, since a confirmed order freezes its terms, not its wording. */}
      <OrderNotesCard orderId={order.id} notes={order.notes} />

      {totals.hasMoqViolation && order.status === "draft" ? (
        <p className="mt-4 text-xs text-warn" data-testid="moq-below-note">{t("moqBelowNote")}</p>
      ) : null}

      {/* How the goods are really packed, and what goes on the boxes: the
          factory's figures feed every document; the labels carry the marks
          and both addresses. A cancelled order ships nothing. */}
      {order.status !== "cancelled" ? (
        <>
          <PackingCard
            orderId={order.id}
            version={order.version}
            lines={rows.map((r) => ({
              productId: r.productId,
              name: r.name,
              sku: r.sku,
              quantity: r.quantity,
              perCarton: r.perCarton,
              cartonCbm: r.cartonCbm,
              cartonKg: r.cartonWeightKg,
              cartons: r.cartons,
              confirmed: r.packingConfirmed,
            }))}
          />
          <SavedFreightEstimate
            key={`${order.id}-${order.version}`}
            orderId={order.id}
            version={order.version}
            initial={freightHistory[0]?.quote ?? null}
            history={freightHistory}
            metrics={freightMetrics}
            targetCurrency={order.displayCurrency}
            rates={liveRates}
            quotes={freightQuotes}
            actual={actualFreightRows.length > 0 ? {
              amount: actualFreightAmount,
              currency: quote,
              count: actualFreightRows.length,
              incomplete: actualFreightIncomplete,
            } : undefined}
          />
          <div className="scroll-mt-20" id="labels">
            <LabelsCard
              orderId={order.id}
              details={{
                version: order.version,
                shippingMarks: order.shippingMarks,
                labelWarehouse: order.labelWarehouse,
                labelConsignee: order.labelConsignee,
                labelCustomsStamp: order.labelCustomsStamp,
              }}
              clientConsignee={orderClientConsignee(order, client)}
              lastWarehouse={await lastLabelWarehouse(companyId, order.id)}
              canDownload={order.status === "confirmed" || order.status === "shipped"}
            />
          </div>
        </>
      ) : null}

      {/* The follow-up board's shipment card links here to upload the paperwork. */}
      <div className="mt-4 scroll-mt-20" id="dossier">
        <DossierCard
          orderId={order.id}
          meta={{
            version: order.version,
            taxRegime: order.taxRegime as TaxRegime,
            customsRegime: order.customsRegime,
            marketTransactionNo: order.marketTransactionNo ?? "",
            marketAgencyExport: order.marketAgencyExport,
            customsDeclarationNo: order.customsDeclarationNo ?? "",
            exportContractDate: order.exportContractDate ?? "",
            purchaseContractDate: order.purchaseContractDate ?? "",
            warehouseInDate: order.warehouseInDate ?? "",
            exportDate: order.exportDate ?? "",
            portOfLoading: order.portOfLoading,
            portOfDestination: order.portOfDestination,
            destinationCountry: order.destinationCountry,
            goodsOrigin: order.goodsOrigin,
          }}
          suppliersOrigin={suppliersOrigin}
          otherOrigins={otherOrigins}
          status={dossierStatus}
          declarationCheck={declarationCheck}
          financeOn={!!modules.finance}
          videoMaxMb={DOSSIER_VIDEO_MAX_MB}
          aiSort={visionProvider() !== null}
          pendingDocuments={reviewDocuments}
        />
      </div>

      {/* --- the trade file: documents, money in and out, expenses --- */}
      <div className="mt-8">
        <OrderFinance
          orderId={order.id}
          quoteCurrency={quote}
          supplierCurrency={supplierCurrency}
          payments={finance.payments}
          expenses={finance.expenses}
          suppliers={supplierOptions}
          balances={supplierBalances}
          cashAccounts={bankAccounts.filter((account) => account.trackBalance && account.openingDate && isTailongAccount(account)).map((account) => ({ id: account.id, label: account.label, currency: account.currency }))}
          rates={liveRates}
        />
      </div>

      <OrderResult fin={fin} orderId={order.id} currencies={resultCurrencies} />

      <OrderChangelog companyId={companyId} orderId={order.id} locale={locale} />
    </div>
  );
}
