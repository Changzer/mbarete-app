"use server";

import { z } from "zod";
import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "@/i18n/navigation";
import { getLocale } from "next-intl/server";
import type { Locale } from "@/i18n/routing";
import { db, one } from "@/db";
import {
  orders,
  orderItems,
  products,
  orderDocuments,
  orderPayments,
  orderExpenses,
  orderEvents,
  bankAccounts,
} from "@/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { requireUser, requireAdmin, requireModuleAction } from "@/lib/authz";
import {
  isBelowMoq,
  lineCbm,
  lineWeightKg,
  lineTotal,
  supplierUnitCost,
  fullCartons,
  deriveLineFigures,
} from "@/lib/calculations";
import { buildPartiesSnapshot, parsePartiesSnapshot, refreshClientSnapshot } from "@/lib/parties-snapshot";
import { nextOrderNumber, getExchangeRates } from "@/lib/queries/orders";
import { freightQuoteSchema } from "@/lib/shipping-rate-schema";
import { recordFreightRevision, recalculateStoredFreight } from "@/lib/order-freight";
import { getOrderFreightHistory } from "@/lib/queries/freight";
import { getLegalEntities, getLegalEntity, resolveLegalEntityId } from "@/lib/queries/legal-entities";
import { canTransition, isEditable, isDeletable, statusConfirmation } from "@/lib/order-status";
import { deleteUpload } from "@/lib/uploads";
import { followupFilesOfOrder } from "@/lib/followup-server";
import { syncProductsFromOffers } from "@/lib/queries/offers";
import { logOrderEvent, diffOrderEdit, type OrderChange } from "@/lib/order-log";
import { formatMoney } from "@/lib/money";
import { defaultBankAccount } from "@/lib/proforma-bank";
import { canonicalCurrencyCode } from "@/lib/currency";
import { contacts } from "@/db/schema";

const orderItemInput = z.object({
  productId: z.number().int().positive(),
  quantity: z.number().int().positive(),
  /** the invoiced price per unit, chosen on the order line */
  sellPrice: z.number().positive(),
});

const orderInput = z.object({
  clientId: z.number().int().positive(),
  displayCurrency: z.string().trim().min(1).max(8).transform(canonicalCurrencyCode),
  secondaryCurrency: z.string().trim().min(1).max(8).transform(canonicalCurrencyCode),
  commissionPct: z.number().min(0),
  legalEntityId: z.number().int().positive().optional(),
  notes: z.string().default(""),
  status: z.enum(["draft", "confirmed"]),
  items: z.array(orderItemInput).min(1),
  freight: freightQuoteSchema.optional(),
});

async function requireSession() {
  const user = await requireUser();
  // The whole file is the orders module; a company without it gets refusals,
  // not writes, whatever the UI claimed.
  await requireModuleAction(user, "orders");
  return user;
}

async function logLatestFreight(companyId: number, orderId: number, userId: number) {
  const [snapshot] = await getOrderFreightHistory(companyId, orderId);
  if (!snapshot) return;
  await logOrderEvent(orderId, userId, "freight_estimated", {
    mode: snapshot.quote.mode,
    basis: snapshot.quote.basis,
    amount: snapshot.result.amount,
    currency: snapshot.result.currency,
    convertedAmount: snapshot.result.convertedAmount,
    targetCurrency: snapshot.result.targetCurrency,
  });
}

async function buildOrderItemRows(
  companyId: number,
  items: { productId: number; quantity: number; sellPrice: number }[],
  /** The order's quote currency: every sell price on it is entered in this. */
  sellCurrency: string,
) {
  const productIds = items.map((i) => i.productId);
  // The cached supplier/price/MOQ must be the catalog's current winner.
  await syncProductsFromOffers(companyId, productIds);
  const productRows = await db
    .select({ product: products, supplier: contacts })
    .from(products)
    .leftJoin(contacts, and(eq(contacts.companyId, companyId), eq(contacts.id, products.supplierId)))
    .where(and(eq(products.companyId, companyId), inArray(products.id, productIds)));
  const productMap = new Map(productRows.map(({ product, supplier }) => [product.id, {
    ...product,
    supplierIdSnapshot: supplier?.id ?? null,
    supplierNameEnSnapshot: supplier?.companyName ?? "",
    supplierNameZhSnapshot: supplier?.companyNameZh ?? "",
  }]));

  const rows = items.map(({ productId, quantity, sellPrice }) => {
    const product = productMap.get(productId);
    if (!product) throw new Error(`product ${productId} not found`);
    return {
      productId,
      quantity,
      unitPriceSnapshot: supplierUnitCost(product),
      sellPriceSnapshot: sellPrice,
      currencySnapshot: product.currency,
      moqSnapshot: product.moq,
      lineTotal: lineTotal(product, quantity),
      lineCbm: lineCbm(product, quantity),
      lineWeightKg: lineWeightKg(product, quantity),
      cartonsSnapshot: fullCartons(product, quantity),
      // The line's own copy of everything it will ever need — identity for
      // the documents, carton inputs for quantity edits, and the currency
      // this sell price was quoted in: the order's quote currency, which
      // the builder converts the catalog default into before it is typed.
      skuSnapshot: product.sku,
      nameEnSnapshot: product.nameEn,
      nameZhSnapshot: product.nameZh,
      supplierCodeSnapshot: product.supplierCode ?? "",
      supplierIdSnapshot: product.supplierIdSnapshot,
      supplierNameEnSnapshot: product.supplierNameEnSnapshot,
      supplierNameZhSnapshot: product.supplierNameZhSnapshot,
      qtyPerBoxSnapshot: product.qtyPerBox,
      cartonCbmSnapshot: product.cbm,
      cartonWeightSnapshot: product.weightKg,
      sellCurrencySnapshot: sellCurrency,
    };
  });

  const hasMoqViolation = rows.some((r) => isBelowMoq(r.quantity, r.moqSnapshot));
  return { rows, hasMoqViolation };
}

type OrderItemRow = Awaited<ReturnType<typeof buildOrderItemRows>>["rows"][number] & { packingConfirmed?: boolean };
type StoredItem = typeof orderItems.$inferSelect;

/**
 * An ordinary edit's line rows: existing lines KEEP their stored snapshots —
 * only quantity and sell price belong to the edit, and quantity-derived
 * figures recompute from the line's own frozen inputs, never from the live
 * catalog (that is what the deliberate Update-from-catalog is for). Lines
 * new to the order snapshot the catalog now, exactly as at creation.
 */
async function buildEditedItemRows(
  companyId: number,
  before: StoredItem[],
  items: { productId: number; quantity: number; sellPrice: number }[],
  sellCurrency: string,
): Promise<{ rows: OrderItemRow[]; hasMoqViolation: boolean }> {
  const beforeByProduct = new Map(before.map((i) => [i.productId, i]));
  const added = items.filter((i) => !beforeByProduct.has(i.productId));
  const freshByProduct = new Map<number, OrderItemRow>();
  if (added.length > 0) {
    const { rows } = await buildOrderItemRows(companyId, added, sellCurrency);
    for (const row of rows) freshByProduct.set(row.productId, row);
  }

  const rows = items.map(({ productId, quantity, sellPrice }) => {
    const prior = beforeByProduct.get(productId);
    if (!prior) return freshByProduct.get(productId)!;
    const derived = deriveLineFigures(
      {
        unitPrice: prior.unitPriceSnapshot,
        qtyPerBox: prior.qtyPerBoxSnapshot,
        cartonCbm: prior.cartonCbmSnapshot,
        cartonWeightKg: prior.cartonWeightSnapshot,
      },
      quantity,
    );
    return {
      productId,
      quantity,
      unitPriceSnapshot: prior.unitPriceSnapshot,
      sellPriceSnapshot: sellPrice,
      currencySnapshot: prior.currencySnapshot,
      moqSnapshot: prior.moqSnapshot,
      lineTotal: derived.lineTotal,
      // A line without carton inputs (product deleted before the backfill,
      // or registered without packing) keeps its stored figures — deriving
      // from zeros would erase logistics the quote was made with.
      lineCbm: prior.qtyPerBoxSnapshot > 0 ? derived.lineCbm : prior.lineCbm,
      lineWeightKg: prior.qtyPerBoxSnapshot > 0 ? derived.lineWeightKg : prior.lineWeightKg,
      cartonsSnapshot: prior.qtyPerBoxSnapshot > 0 ? derived.cartons : prior.cartonsSnapshot,
      skuSnapshot: prior.skuSnapshot,
      nameEnSnapshot: prior.nameEnSnapshot,
      nameZhSnapshot: prior.nameZhSnapshot,
      supplierCodeSnapshot: prior.supplierCodeSnapshot,
      supplierIdSnapshot: prior.supplierIdSnapshot,
      supplierNameEnSnapshot: prior.supplierNameEnSnapshot,
      supplierNameZhSnapshot: prior.supplierNameZhSnapshot,
      qtyPerBoxSnapshot: prior.qtyPerBoxSnapshot,
      cartonCbmSnapshot: prior.cartonCbmSnapshot,
      cartonWeightSnapshot: prior.cartonWeightSnapshot,
      // The factory's figures stay the factory's through an ordinary edit.
      packingConfirmed: prior.packingConfirmed,
      // The edit re-enters every sell price in the order's quote currency
      // (the builder converted older quotes on load), so it is the line's.
      sellCurrencySnapshot: sellCurrency,
    };
  });

  const hasMoqViolation = rows.some((r) => isBelowMoq(r.quantity, r.moqSnapshot));
  return { rows, hasMoqViolation };
}

export type OrderActionResult = { error?: string };

export async function createOrder(input: unknown): Promise<OrderActionResult> {
  const user = await requireSession();

  const parsed = orderInput.safeParse(input);
  if (!parsed.success) return { error: "invalid" };
  const data = parsed.data;

  // The client must be this company's contact — a form can post any id.
  const client = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.companyId, user.companyId), eq(contacts.id, data.clientId)))
    .limit(1)
    .then(one);
  if (!client) return { error: "invalid" };
  const legalEntityId = await resolveLegalEntityId(user.companyId, data.legalEntityId);
  if (!legalEntityId) return { error: "invalid" };
  const issuer = await getLegalEntity(user.companyId, legalEntityId);

  // A line below its MOQ is a warning, never a block: small first orders and
  // samples are negotiated below MOQ all the time.
  const { rows } = await buildOrderItemRows(user.companyId, data.items, data.displayCurrency);

  // Freeze the rates used, so a saved quote does not move when rates change.
  const exchangeRates = await getExchangeRates(user.companyId);
  const ratesSnapshot = JSON.stringify(exchangeRates);
  // Freeze the bank too: the proforma must keep printing the same account
  // even if Settings later changes which one is the default.
  const companyBanks = await db
    .select()
    .from(bankAccounts)
    .where(and(eq(bankAccounts.companyId, user.companyId), eq(bankAccounts.legalEntityId, legalEntityId)));
  const defaultBank = defaultBankAccount(companyBanks);

  // Born confirmed — the parties freeze immediately, same as any confirm.
  const partiesSnapshot =
    data.status === "confirmed"
      ? await buildPartiesSnapshot(user.companyId, data.clientId, defaultBank?.id ?? null, { legalEntityId })
      : null;

  const orderId = await db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(orders)
      .values({
        companyId: user.companyId,
        orderNumber: `${issuer?.documentPrefix ?? ""}${nextOrderNumber()}`,
        clientId: data.clientId,
        legalEntityId,
        status: data.status,
        displayCurrency: data.displayCurrency,
        secondaryCurrency: data.secondaryCurrency,
        commissionPct: data.commissionPct,
        ratesSnapshot,
        bankAccountId: defaultBank?.id ?? null,
        partiesSnapshot,
        notes: data.notes,
        createdBy: user.id,
        updatedBy: user.id,
        updatedAt: new Date().toISOString(),
      })
      .returning({ id: orders.id });

    for (const row of rows) {
      await tx.insert(orderItems).values({ companyId: user.companyId, orderId: inserted.id, ...row });
    }
    if (data.freight) {
      await recordFreightRevision(tx, {
        companyId: user.companyId,
        orderId: inserted.id,
        userId: user.id,
        orderVersion: 1,
        displayCurrency: data.displayCurrency,
        quote: data.freight,
        lines: rows,
        rates: exchangeRates,
      });
    }
    return inserted.id;
  });

  await logOrderEvent(orderId, user.id, "created", {});

  revalidatePath("/orders");
  return redirect({ href: `/orders/${orderId}`, locale: (await getLocale()) as Locale });
}

export async function updateOrder(
  id: number,
  input: unknown,
): Promise<OrderActionResult> {
  const user = await requireSession();
  const userId = user.id;

  const parsed = orderInput.extend({ version: z.number().int().min(1) }).safeParse(input);
  if (!parsed.success) return { error: "invalid" };
  const data = parsed.data;

  // The client must be this company's contact — a form can post any id, and
  // the composite FK would otherwise reject the write with a raw 500.
  const client = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.companyId, user.companyId), eq(contacts.id, data.clientId)))
    .limit(1)
    .then(one);
  if (!client) return { error: "invalid" };

  // The state being replaced, captured for the changelog before it is gone.
  // Scoped: this is also what stops an id from another company being edited.
  const before = await db
    .select()
    .from(orders)
    .where(and(eq(orders.companyId, user.companyId), eq(orders.id, id)))
    .limit(1)
    .then(one);
  if (!before) return { error: "not-found" };
  // Shipped records must be deliberately reopened before editing. Cancelled
  // orders can still reopen through the builder.
  if (!isEditable(before.status)) return { error: "frozen" };
  if (!canTransition(before.status, data.status)) return { error: "frozen" };
  const legalEntityId = await resolveLegalEntityId(user.companyId, data.legalEntityId ?? before.legalEntityId);
  if (!legalEntityId) return { error: "invalid" };
  const issuerChanged = before.legalEntityId !== null && before.legalEntityId !== legalEntityId;
  if (issuerChanged && before.status !== "draft") return { error: "issuerLocked" };
  if (issuerChanged) {
    const [payment] = await db.select({ id: orderPayments.id }).from(orderPayments).where(eq(orderPayments.orderId, id)).limit(1);
    const [expense] = await db.select({ id: orderExpenses.id }).from(orderExpenses).where(eq(orderExpenses.orderId, id)).limit(1);
    if (payment || expense) return { error: "issuerLocked" };
  }
  const beforeItems = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, id));

  // Existing lines keep their snapshots; only new lines read the catalog.
  const { rows } = await buildEditedItemRows(user.companyId, beforeItems, data.items, data.displayCurrency);

  // The parties freeze at confirmation. A deliberate save of a confirmed order
  // refreshes the client from its current contact, but never moves the seller,
  // bank or another order. Drafts render live; re-confirming takes a fresh copy.
  const partiesSnapshot =
    data.status === "draft"
      ? null
      : before.status !== "confirmed" || before.clientId !== data.clientId
        ? await buildPartiesSnapshot(user.companyId, data.clientId, issuerChanged ? null : before.bankAccountId, { legalEntityId })
        : refreshClientSnapshot(before.partiesSnapshot, client);

  const liveRates = await getExchangeRates(user.companyId);
  const outcome = await db.transaction(async (tx) => {
    const won = await tx
      .update(orders)
      .set({
        updatedBy: userId,
        clientId: data.clientId,
        legalEntityId,
        bankAccountId: issuerChanged ? null : before.bankAccountId,
        status: data.status,
        displayCurrency: data.displayCurrency,
        secondaryCurrency: data.secondaryCurrency,
        commissionPct: data.commissionPct,
        // ratesSnapshot deliberately untouched: the quote's rates froze
        // when it was created, and an edit must not move its conversions.
        partiesSnapshot,
        notes: data.notes,
        version: data.version + 1,
        updatedAt: new Date().toISOString(),
      })
      .where(
        and(
          eq(orders.companyId, user.companyId),
          eq(orders.id, id),
          // Optimistic concurrency: this edit was built on the version the
          // builder loaded. If the order moved since, nothing is written.
          eq(orders.version, data.version),
        ),
      )
      .returning({ id: orders.id });
    if (won.length === 0) return { conflicted: true, freightChanged: false };

    await tx.delete(orderItems).where(eq(orderItems.orderId, id));
    for (const row of rows) {
      await tx.insert(orderItems).values({ companyId: user.companyId, orderId: id, ...row });
    }
    const freightChanged = data.freight
      ? await recordFreightRevision(tx, {
          companyId: user.companyId,
          orderId: id,
          userId,
          orderVersion: data.version + 1,
          displayCurrency: data.displayCurrency,
          quote: data.freight,
          lines: rows,
          rates: liveRates,
        })
      : await recalculateStoredFreight(tx, {
          companyId: user.companyId,
          orderId: id,
          userId,
          orderVersion: data.version + 1,
          displayCurrency: data.displayCurrency,
          lines: rows,
        });
    return { conflicted: false, freightChanged };
  });
  if (outcome.conflicted) return { error: "conflict" };

  {
    const productIds = [
      ...new Set([...beforeItems.map((i) => i.productId), ...rows.map((r) => r.productId)]),
    ];
    const productRows = productIds.length
      ? await db.select().from(products).where(inArray(products.id, productIds))
      : [];
    const skuById = new Map(productRows.map((p) => [p.id, p.sku]));
    const clientIds = [...new Set([before.clientId, data.clientId])];
    const clientRows = await db
      .select()
      .from(contacts)
      .where(inArray(contacts.id, clientIds));
    const clientById = new Map(clientRows.map((c) => [c.id, c.companyName]));

    const changes = diffOrderEdit(
      before,
      beforeItems.map((i) => ({
        productId: i.productId,
        quantity: i.quantity,
        // What was effectively charged: pre-sell-price rows store 0.
        sellPrice: i.sellPriceSnapshot > 0 ? i.sellPriceSnapshot : i.unitPriceSnapshot,
      })),
      data,
      rows.map((r) => ({
        productId: r.productId,
        quantity: r.quantity,
        sellPrice: r.sellPriceSnapshot,
      })),
      (pid) => skuById.get(pid) ?? `#${pid}`,
      (cid) => clientById.get(cid) ?? `#${cid}`,
    );
    // An unchanged client preserves the snapshot exactly; a changed one is an
    // explicit client-detail refresh on this order, not a global contact rewrite.
    if (before.status === "confirmed" && before.clientId === data.clientId && before.partiesSnapshot !== partiesSnapshot) {
      changes.push({ code: "client_details" });
    }
    // An edit that changed nothing is not history worth keeping.
    if (changes.length > 0) {
      await logOrderEvent(id, userId, "edited", { changes });
    }
  }

  if (issuerChanged) {
    const entities = await getLegalEntities(user.companyId);
    await logOrderEvent(id, userId, "issuer_changed", {
      from: entities.find((entity) => entity.id === before.legalEntityId)?.name ?? "—",
      to: entities.find((entity) => entity.id === legalEntityId)?.name ?? "—",
    });
  }
  if (outcome.freightChanged) await logLatestFreight(user.companyId, id, userId);
  revalidatePath("/orders");
  revalidatePath(`/orders/${id}`);
  return redirect({ href: `/orders/${id}`, locale: (await getLocale()) as Locale });
}

export async function setOrderStatus(
  id: number,
  status: "draft" | "confirmed" | "shipped" | "cancelled",
  expectedVersion?: number,
  confirmation?: "ship" | "reopen",
): Promise<OrderActionResult> {
  const user = await requireSession();
  const parsed = z.object({
    id: z.number().int().positive(),
    status: z.enum(["draft", "confirmed", "shipped", "cancelled"]),
    expectedVersion: z.number().int().positive().optional(),
    confirmation: z.enum(["ship", "reopen"]).optional(),
  }).safeParse({ id, status, expectedVersion, confirmation });
  if (!parsed.success) return { error: "invalid" };

  // The order must be this company's before anything is read off it or written
  // to it — a serial id from another tenant must never be found here.
  const current = await db
    .select()
    .from(orders)
    .where(and(eq(orders.companyId, user.companyId), eq(orders.id, id)))
    .limit(1)
    .then(one);
  if (!current) return { error: "not-found" };

  if (expectedVersion !== undefined && expectedVersion !== current.version) return { error: "conflict" };
  if (!canTransition(current.status, status)) return { error: "frozen" };
  if (current.status === status) return {};
  const requiredConfirmation = statusConfirmation(current.status, status);
  if (requiredConfirmation && (confirmation !== requiredConfirmation || expectedVersion === undefined)) {
    return { error: "confirmation" };
  }

  const reopening = current.status === "shipped" && status === "confirmed";

  // Reopening is only a status correction. Preserve the confirmed parties,
  // bank, rates and line snapshots even if the live catalog/settings changed.
  const partiesSnapshot =
    status === "confirmed" && !reopening
      ? await buildPartiesSnapshot(user.companyId, current.clientId, current.bankAccountId, { legalEntityId: current.legalEntityId })
      : status === "draft"
        ? null
        : current.partiesSnapshot;

  try {
    const changed = await db.transaction(async (tx) => {
      const won = await tx
        .update(orders)
        .set({
          status,
          partiesSnapshot,
          updatedBy: user.id,
          version: current.version + 1,
          updatedAt: new Date().toISOString(),
        })
        .where(and(
          eq(orders.companyId, user.companyId),
          eq(orders.id, id),
          eq(orders.status, current.status),
          eq(orders.version, expectedVersion ?? current.version),
        ))
        .returning({ id: orders.id });
      if (won.length === 0) return false;
      // The correction and its history must commit together. A failed log
      // write must never leave an order silently shipped or reopened.
      await tx.insert(orderEvents).values({
        companyId: user.companyId, orderId: id, userId: user.id, kind: "status",
        payload: JSON.stringify({ from: current.status, to: status }),
      });
      return true;
    });
    if (!changed) return { error: "conflict" };
  } catch {
    return { error: "failed" };
  }

  revalidatePath("/orders");
  revalidatePath(`/orders/${id}`);
  return {};
}

const orderNotesInput = z
  .string()
  .max(2000)
  // Form submission turns line breaks into CRLF; store them plain.
  .transform((v) => v.replace(/\r\n?/g, "\n").trim());

/**
 * The notes printed on the proforma: terms, what the price includes, how
 * the goods are inspected. They are document text, not commercial terms,
 * so they stay editable on any status — a confirmed order's lines and
 * prices are frozen, its wording is not — and every change is logged.
 */
export async function updateOrderNotes(orderId: number, input: unknown): Promise<{ error?: string }> {
  const user = await requireSession();
  const parsed = orderNotesInput.safeParse(input);
  if (!parsed.success) return { error: "invalid" };
  const notes = parsed.data;

  const current = await db
    .select()
    .from(orders)
    .where(and(eq(orders.companyId, user.companyId), eq(orders.id, orderId)))
    .limit(1)
    .then(one);
  if (!current) return { error: "not-found" };
  if (current.notes === notes) return {};

  const won = await db.update(orders)
    .set({ notes, version: current.version + 1, updatedAt: new Date().toISOString() })
    .where(
      and(
        eq(orders.companyId, user.companyId),
        eq(orders.id, orderId),
        // Optimistic concurrency, as everywhere on the order row.
        eq(orders.version, current.version),
      ),
    )
    .returning({ id: orders.id });
  if (won.length === 0) return { error: "conflict" };

  await logOrderEvent(orderId, user.id, "edited", { changes: [{ code: "notes" }] });
  revalidatePath("/[locale]/orders/[id]", "page");
  revalidatePath("/[locale]/orders/[id]/proforma", "page");
  return {};
}

/**
 * Which bank account the order's proforma prints. Logged like any other
 * edit: the client is told where to pay, so switching accounts is a change
 * worth remembering.
 */
export async function setOrderBankAccount(orderId: number, bankAccountId: number) {
  const user = await requireSession();

  const current = await db
    .select()
    .from(orders)
    .where(and(eq(orders.companyId, user.companyId), eq(orders.id, orderId)))
    .limit(1)
    .then(one);
  if (!current) return;
  // A shipped order's proforma is a record of where the money was asked to
  // go — its payment details do not change after the fact.
  if (!isEditable(current.status)) return;
  const target = await db
    .select()
    .from(bankAccounts)
    .where(and(eq(bankAccounts.companyId, user.companyId), eq(bankAccounts.id, bankAccountId)))
    .limit(1)
    .then(one);
  if (!target || (current.legalEntityId !== null && target.legalEntityId !== current.legalEntityId) || current.bankAccountId === bankAccountId) return;

  const before = current.bankAccountId
    ? await db
        .select()
        .from(bankAccounts)
        .where(eq(bankAccounts.id, current.bankAccountId))
        .limit(1)
        .then(one)
    : undefined;

  // A confirmed order's frozen parties follow this deliberate, logged
  // choice: the bank block updates to the newly selected account as it
  // stands now, everything else in the freeze stays put.
  let partiesSnapshot = current.partiesSnapshot;
  const parsed = parsePartiesSnapshot(current.partiesSnapshot);
  if (parsed) {
    const { bankName, accountName, accountNumber, swift, bankAddress } = target;
    parsed.bank = { bankName, accountName, accountNumber, swift, bankAddress };
    partiesSnapshot = JSON.stringify(parsed);
  }

  const won = await db.update(orders)
    .set({
      bankAccountId,
      partiesSnapshot,
      version: current.version + 1,
      updatedAt: new Date().toISOString(),
    })
    .where(
      and(
        eq(orders.companyId, user.companyId),
        eq(orders.id, orderId),
        // Optimistic concurrency, same as updateOrder: the snapshot spliced
        // above came from the row as read. If the order moved since, writing
        // it would silently undo the concurrent edit's freeze — so nothing
        // is written and no event is logged.
        eq(orders.version, current.version),
      ),
    )
    .returning({ id: orders.id });
  if (won.length === 0) return;

  await logOrderEvent(orderId, user.id, "edited", {
    changes: [{ code: "bank", from: before?.label ?? "—", to: target.label }],
  });

  // Pattern form — the real routes are locale-prefixed, so literal
  // locale-less paths would name pages that do not exist.
  revalidatePath("/[locale]/orders/[id]", "page");
  revalidatePath("/[locale]/orders/[id]/proforma", "page");
}

export async function deleteOrder(id: number) {
  const admin = await requireAdmin();
  await requireModuleAction(admin, "orders");

  const existing = await db
    .select({ id: orders.id, status: orders.status })
    .from(orders)
    .where(and(eq(orders.companyId, admin.companyId), eq(orders.id, id)))
    .limit(1)
    .then(one);
  if (!existing) return;
  // Confirmed and shipped orders are business records: cancel first, then
  // delete — never straight from live to gone.
  if (!isDeletable(existing.status)) return;

  // Document and receipt rows cascade with the order; the files would stay
  // behind in the uploads volume forever if they were not removed here.
  const [documents, payments, expenses, followupFiles] = await Promise.all([
    db.select().from(orderDocuments).where(eq(orderDocuments.orderId, id)),
    db.select().from(orderPayments).where(eq(orderPayments.orderId, id)),
    db.select().from(orderExpenses).where(eq(orderExpenses.orderId, id)),
    followupFilesOfOrder(id),
  ]);

  await db.delete(orders).where(and(eq(orders.companyId, admin.companyId), eq(orders.id, id)));
  for (const doc of documents) {
    await deleteUpload(doc.path);
  }
  for (const row of [...payments, ...expenses]) {
    if (row.receiptPath) await deleteUpload(row.receiptPath);
  }
  // Photos and files posted on the order's follow-up cards go the same way.
  for (const path of followupFiles) {
    await deleteUpload(path);
  }

  revalidatePath("/orders");
  redirect({ href: "/orders", locale: (await getLocale()) as Locale });
}

/**
 * Update-from-catalog: the deliberate counterpart to line snapshots.
 *
 * Lines freeze the product at add time so a confirmed, paid quote can never
 * drift when the catalog moves — but a product registered incomplete (no
 * carton data yet) used to force delete-and-re-add once the supplier filled
 * it in. This pulls the CATALOG'S half of a line up to date — unit cost,
 * currency, MOQ, carton count, CBM, weight — and never touches the DEAL'S
 * half: the quantity and the sell price quoted to the client stay exactly
 * as agreed. Preview first, apply on confirmation, every change logged.
 */

export type LineRefreshDiff = {
  sku: string;
  name: string;
  cost?: { from: number; to: number; fromCurrency: string; toCurrency: string };
  moq?: { from: number; to: number };
  cbm?: { from: number; to: number };
  weightKg?: { from: number; to: number };
  cartons?: { from: number; to: number };
  supplier?: { from: string | null; to: string | null };
};

const near = (a: number, b: number) => Math.abs(a - b) < 0.0005;

async function computeCatalogRefresh(companyId: number, orderId: number) {
  const order = await db
    .select()
    .from(orders)
    .where(and(eq(orders.companyId, companyId), eq(orders.id, orderId)))
    .limit(1)
    .then(one);
  if (!order) return { error: "invalid" as const };
  // Shipped and cancelled orders are records of what happened; they hold.
  if (order.status !== "draft" && order.status !== "confirmed") {
    return { error: "frozen" as const };
  }

  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
  // Refresh against the supplier the catalog actually leads with today.
  await syncProductsFromOffers(companyId, items.map((i) => i.productId));
  const productRows = await db
    .select({ product: products, supplier: contacts })
    .from(products)
    .leftJoin(contacts, and(eq(contacts.companyId, companyId), eq(contacts.id, products.supplierId)))
    .where(
      and(eq(products.companyId, companyId), inArray(products.id, items.map((i) => i.productId))),
    );
  const productMap = new Map(productRows.map(({ product, supplier }) => [product.id, {
    ...product,
    supplierIdSnapshot: supplier?.id ?? null,
    supplierNameEnSnapshot: supplier?.companyName ?? "",
    supplierNameZhSnapshot: supplier?.companyNameZh ?? "",
  }]));

  const updates: { itemId: number; fresh: Partial<typeof orderItems.$inferInsert>; diff: LineRefreshDiff }[] = [];
  for (const item of items) {
    const product = productMap.get(item.productId);
    if (!product) continue; // a deleted product has nothing fresh to offer

    const fresh = {
      unitPriceSnapshot: supplierUnitCost(product),
      currencySnapshot: product.currency,
      moqSnapshot: product.moq,
      lineTotal: lineTotal(product, item.quantity),
      lineCbm: lineCbm(product, item.quantity),
      lineWeightKg: lineWeightKg(product, item.quantity),
      cartonsSnapshot: fullCartons(product, item.quantity),
      // The catalog's half of the line refreshes whole: identity and carton
      // inputs come along with the figures. The DEAL's half — quantity,
      // sell price, sell currency — is never touched here.
      skuSnapshot: product.sku,
      nameEnSnapshot: product.nameEn,
      nameZhSnapshot: product.nameZh,
      supplierCodeSnapshot: product.supplierCode ?? "",
      supplierIdSnapshot: product.supplierIdSnapshot,
      supplierNameEnSnapshot: product.supplierNameEnSnapshot,
      supplierNameZhSnapshot: product.supplierNameZhSnapshot,
      qtyPerBoxSnapshot: product.qtyPerBox,
      cartonCbmSnapshot: product.cbm,
      cartonWeightSnapshot: product.weightKg,
    };
    // Packing the factory confirmed on the order outranks the catalog's quote:
    // the line keeps it, and its cartons, volume and weight with it.
    if (item.packingConfirmed) {
      Object.assign(fresh, {
        lineCbm: item.lineCbm,
        lineWeightKg: item.lineWeightKg,
        cartonsSnapshot: item.cartonsSnapshot,
        qtyPerBoxSnapshot: item.qtyPerBoxSnapshot,
        cartonCbmSnapshot: item.cartonCbmSnapshot,
        cartonWeightSnapshot: item.cartonWeightSnapshot,
      });
    }

    const diff: LineRefreshDiff = { sku: product.sku, name: product.nameEn || product.nameZh };
    if (item.unitPriceSnapshot !== fresh.unitPriceSnapshot || item.currencySnapshot !== fresh.currencySnapshot) {
      diff.cost = {
        from: item.unitPriceSnapshot,
        to: fresh.unitPriceSnapshot,
        fromCurrency: item.currencySnapshot,
        toCurrency: fresh.currencySnapshot,
      };
    }
    if (item.moqSnapshot !== fresh.moqSnapshot) diff.moq = { from: item.moqSnapshot, to: fresh.moqSnapshot };
    if (!near(item.lineCbm, fresh.lineCbm)) diff.cbm = { from: item.lineCbm, to: fresh.lineCbm };
    if (!near(item.lineWeightKg, fresh.lineWeightKg)) {
      diff.weightKg = { from: item.lineWeightKg, to: fresh.lineWeightKg };
    }
    if (item.cartonsSnapshot !== fresh.cartonsSnapshot) {
      diff.cartons = { from: item.cartonsSnapshot, to: fresh.cartonsSnapshot };
    }

    if (fresh.supplierIdSnapshot !== item.supplierIdSnapshot ||
        fresh.supplierNameEnSnapshot !== item.supplierNameEnSnapshot ||
        fresh.supplierNameZhSnapshot !== item.supplierNameZhSnapshot) {
      // Show identity as well as the name: two contacts may share a label.
      const label = (id: number | null, en: string, zh: string) =>
        id === null ? null : `${[...new Set([en, zh].filter(Boolean))].join(" / ") || "#" + id} · #${id}`;
      diff.supplier = {
        from: label(item.supplierIdSnapshot, item.supplierNameEnSnapshot, item.supplierNameZhSnapshot),
        to: label(fresh.supplierIdSnapshot, fresh.supplierNameEnSnapshot, fresh.supplierNameZhSnapshot),
      };
    }

    // A renamed or re-SKU'd product is also the catalog's half: the refresh
    // carries it onto the line (the coded diffs below stay money/logistics —
    // the refresh event itself is the log entry for identity).
    const identityChanged =
      fresh.skuSnapshot !== item.skuSnapshot ||
      fresh.nameEnSnapshot !== item.nameEnSnapshot ||
      fresh.nameZhSnapshot !== item.nameZhSnapshot ||
      fresh.supplierCodeSnapshot !== item.supplierCodeSnapshot ||
      fresh.qtyPerBoxSnapshot !== item.qtyPerBoxSnapshot ||
      !near(fresh.cartonCbmSnapshot, item.cartonCbmSnapshot) ||
      !near(fresh.cartonWeightSnapshot, item.cartonWeightSnapshot);

    if (diff.cost || diff.moq || diff.cbm || diff.weightKg || diff.cartons || diff.supplier || identityChanged) {
      updates.push({ itemId: item.id, fresh, diff });
    }
  }
  // Approval is for the exact preview, not whatever the catalog says later.
  const fingerprint = createHash("sha256").update(JSON.stringify({
    orderId, version: order.version, updates: [...updates].sort((a, b) => a.itemId - b.itemId),
  })).digest("hex");
  return { order, updates, fingerprint };
}

/** What an update would change, line by line — nothing is written. */
export async function previewCatalogRefresh(
  orderId: number,
): Promise<{ error?: string; diffs?: LineRefreshDiff[]; fingerprint?: string }> {
  const user = await requireSession();
  const result = await computeCatalogRefresh(user.companyId, orderId);
  if ("error" in result) return { error: result.error };
  return { diffs: result.updates.map((u) => u.diff), fingerprint: result.fingerprint };
}

/** Applies the refresh. Recomputed here — a stale preview never gets written. */
export async function applyCatalogRefresh(
  orderId: number,
  previewFingerprint: string,
): Promise<{ error?: string; updated?: number }> {
  const user = await requireSession();
  const result = await computeCatalogRefresh(user.companyId, orderId);
  if ("error" in result) return { error: result.error };
  if (previewFingerprint !== result.fingerprint) return { error: "conflict" };
  if (result.updates.length === 0) return { updated: 0 };

  const changes: OrderChange[] = [];
  for (const { diff } of result.updates) {
    if (diff.supplier) changes.push({ code: "line_supplier", sku: diff.sku, ...diff.supplier });
    if (diff.cost) {
      changes.push({
        code: "line_cost",
        sku: diff.sku,
        from: formatMoney(diff.cost.from, diff.cost.fromCurrency, 4),
        to: formatMoney(diff.cost.to, diff.cost.toCurrency, 4),
      });
    }
    if (diff.cbm || diff.weightKg || diff.cartons) {
      changes.push({
        code: "line_specs",
        sku: diff.sku,
        cbmFrom: diff.cbm?.from ?? null,
        cbmTo: diff.cbm?.to ?? null,
        kgFrom: diff.weightKg?.from ?? null,
        kgTo: diff.weightKg?.to ?? null,
      });
    }
    if (diff.moq) changes.push({ code: "line_moq", sku: diff.sku, from: diff.moq.from, to: diff.moq.to });
  }

  const currentItems = await db
    .select()
    .from(orderItems)
    .where(and(eq(orderItems.companyId, user.companyId), eq(orderItems.orderId, orderId)));
  const refreshById = new Map(result.updates.map((update) => [update.itemId, update.fresh]));
  // One transaction, entered by winning the version race: the refresh was
  // computed against the order as read above, so an edit landing in between
  // makes this computation stale — that's a conflict, never a half-applied
  // mix of old and new lines. Winning also moves the version, so a stale
  // editor's later save conflicts in turn instead of overwriting the refresh.
  const outcome = await db.transaction(async (tx) => {
    const won = await tx
      .update(orders)
      .set({ version: result.order.version + 1, updatedAt: new Date().toISOString() })
      .where(
        and(
          eq(orders.companyId, user.companyId),
          eq(orders.id, orderId),
          eq(orders.version, result.order.version),
        ),
      )
      .returning({ id: orders.id });
    if (won.length === 0) return { conflicted: true, freightChanged: false };
    for (const { itemId, fresh } of result.updates) {
      await tx.update(orderItems).set(fresh).where(eq(orderItems.id, itemId));
    }
    const nextLines = currentItems.map((item) => ({ ...item, ...refreshById.get(item.id) }));
    const freightChanged = await recalculateStoredFreight(tx, {
      companyId: user.companyId,
      orderId,
      userId: user.id,
      orderVersion: result.order.version + 1,
      displayCurrency: result.order.displayCurrency,
      lines: nextLines,
    });
    return { conflicted: false, freightChanged };
  });
  if (outcome.conflicted) return { error: "conflict" };
  await logOrderEvent(orderId, user.id, "refreshed", { changes });
  if (outcome.freightChanged) await logOrderEvent(orderId, user.id, "freight_estimated", { recalculated: true });

  revalidatePath("/[locale]/orders/[id]", "page");
  revalidatePath("/[locale]/orders/[id]/proforma", "page");
  revalidatePath("/orders");
  return { updated: result.updates.length };
}
