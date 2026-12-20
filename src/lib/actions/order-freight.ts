"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db, one } from "@/db";
import { orderItems, orders } from "@/db/schema";
import { requireModuleAction, requireUser } from "@/lib/authz";
import { freightQuoteSchema } from "@/lib/shipping-rate-schema";
import { getExchangeRates } from "@/lib/queries/orders";
import { recordFreightRevision } from "@/lib/order-freight";
import { getOrderFreightHistory } from "@/lib/queries/freight";
import { logOrderEvent } from "@/lib/order-log";

const inputSchema = z.object({
  version: z.number().int().min(1),
  quote: freightQuoteSchema,
});

export type OrderFreightResult = { error?: "invalid" | "notFound" | "frozen" | "conflict"; version?: number };

export async function saveOrderFreightEstimate(orderId: number, input: unknown): Promise<OrderFreightResult> {
  const user = await requireUser();
  await requireModuleAction(user, "orders");
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success || !Number.isInteger(orderId) || orderId <= 0) return { error: "invalid" };

  const order = await db
    .select()
    .from(orders)
    .where(and(eq(orders.companyId, user.companyId), eq(orders.id, orderId)))
    .limit(1)
    .then(one);
  if (!order) return { error: "notFound" };
  if (order.status === "cancelled") return { error: "frozen" };
  if (order.version !== parsed.data.version) return { error: "conflict" };
  const lines = await db
    .select()
    .from(orderItems)
    .where(and(eq(orderItems.companyId, user.companyId), eq(orderItems.orderId, orderId)));
  const rates = await getExchangeRates(user.companyId);
  const nextVersion = order.version + 1;

  const changed = await db.transaction(async (tx) => {
    const won = await tx
      .update(orders)
      .set({ version: nextVersion, updatedBy: user.id, updatedAt: new Date().toISOString() })
      .where(and(eq(orders.companyId, user.companyId), eq(orders.id, orderId), eq(orders.version, order.version)))
      .returning({ id: orders.id });
    if (won.length === 0) return null;
    return recordFreightRevision(tx, {
      companyId: user.companyId,
      orderId,
      userId: user.id,
      orderVersion: nextVersion,
      displayCurrency: order.displayCurrency,
      quote: parsed.data.quote,
      lines,
      rates,
    });
  });
  if (changed === null) return { error: "conflict" };
  if (changed) {
    const [snapshot] = await getOrderFreightHistory(user.companyId, orderId);
    if (snapshot) {
      await logOrderEvent(orderId, user.id, "freight_estimated", {
        mode: snapshot.quote.mode,
        basis: snapshot.quote.basis,
        amount: snapshot.result.amount,
        currency: snapshot.result.currency,
        convertedAmount: snapshot.result.convertedAmount,
        targetCurrency: snapshot.result.targetCurrency,
      });
    }
  }
  revalidatePath("/[locale]/orders/[id]", "page");
  revalidatePath("/orders");
  return { version: nextVersion };
}
