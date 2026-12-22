"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { db, one } from "@/db";
import { exchangeRates, companyProfile, bankAccounts, orders, legalEntities } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { requireAdmin } from "@/lib/authz";
import { saveUploadedImage, deleteUpload } from "@/lib/uploads";
import { canonicalCurrencyCode } from "@/lib/currency";
import { getLegalEntity, primaryLegalEntity, resolveLegalEntityId } from "@/lib/queries/legal-entities";

// Company profile, banks and exchange rates feed the proforma and every
// price calculation — admin ground, in full.
async function requireSession() {
  return await requireAdmin();
}

const rateSchema = z.object({
  // Other ISO codes stay free-form; the legacy RMB alias canonicalizes to CNY.
  currencyCode: z
    .string()
    .trim()
    .min(1)
    .max(8)
    .transform(canonicalCurrencyCode),
  rateToUsd: z.coerce.number().positive(),
});

export async function upsertExchangeRate(
  _prevState: string | undefined,
  formData: FormData,
): Promise<string | undefined> {
  const admin = await requireSession();

  const parsed = rateSchema.safeParse({
    currencyCode: formData.get("currencyCode"),
    rateToUsd: formData.get("rateToUsd"),
  });
  if (!parsed.success) return "invalid";
  const { currencyCode, rateToUsd } = parsed.data;

  const scope = and(
    eq(exchangeRates.companyId, admin.companyId),
    eq(exchangeRates.currencyCode, currencyCode),
  );
  const existing = await db.select().from(exchangeRates).where(scope).limit(1).then(one);

  if (existing) {
    await db.update(exchangeRates)
      .set({ rateToUsd, updatedAt: new Date().toISOString() })
      .where(scope);
  } else {
    await db
      .insert(exchangeRates)
      .values({ companyId: admin.companyId, currencyCode, rateToUsd });
  }

  revalidatePath("/settings");
  revalidatePath("/orders");
  return undefined;
}

export async function deleteExchangeRate(currencyCode: string) {
  const admin = await requireSession();
  currencyCode = canonicalCurrencyCode(currencyCode);
  if (currencyCode === "USD") return; // USD is the peg; removing it breaks conversion
  await db
    .delete(exchangeRates)
    .where(
      and(
        eq(exchangeRates.companyId, admin.companyId),
        eq(exchangeRates.currencyCode, currencyCode),
      ),
    );
  revalidatePath("/settings");
  revalidatePath("/orders");
}

/** Everything printed as the vendor block on a proforma invoice. */
const companySchema = z.object({
  companyName: z.string().trim().default(""),
  addressLines: z.string().default(""),
  phone: z.string().trim().default(""),
  email: z.string().trim().default(""),
  website: z.string().trim().default(""),
  taxId: z.string().trim().default(""),
  // Bank details live in bank_accounts now; this schema deliberately leaves
  // the legacy columns alone so old data keeps printing until migrated.
  paymentTerms: z.string().default(""),
  incoterms: z.string().trim().default(""),
  validityDays: z.coerce.number().int().min(0).max(3650).default(30),
  footerNote: z.string().default(""),
  // A currency code from the rate table, or "" for the automatic fallback.
  functionalCurrency: z
    .string()
    .trim()
    .max(8)
    .default("")
    .transform(canonicalCurrencyCode),
});

export async function saveCompanyProfile(
  _prevState: string | undefined,
  formData: FormData,
): Promise<string | undefined> {
  const admin = await requireSession();

  const parsed = companySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return "invalid";
  const data = { ...parsed.data, updatedAt: new Date().toISOString() };
  const requestedEntityId = Number(formData.get("legalEntityId")) || null;
  const entity = requestedEntityId
    ? await getLegalEntity(admin.companyId, requestedEntityId)
    : await primaryLegalEntity(admin.companyId);
  if (requestedEntityId && !entity) return "invalid";
  if (entity) {
    await db.update(legalEntities).set(data).where(eq(legalEntities.id, entity.id));
    if (!entity.isPrimary) {
      revalidatePath("/settings");
      revalidatePath("/orders");
      return undefined;
    }
  }

  // One legacy profile row per workspace; the primary entity mirrors it.
  const existing = await db
    .select()
    .from(companyProfile)
    .where(eq(companyProfile.companyId, admin.companyId))
    .limit(1)
    .then(one);
  if (existing) {
    await db
      .update(companyProfile)
      .set(data)
      .where(eq(companyProfile.companyId, admin.companyId));
  } else {
    await db.insert(companyProfile).values({ companyId: admin.companyId, ...data });
  }

  revalidatePath("/settings");
  revalidatePath("/orders");
  return undefined;
}

const legalEntitySchema = z.object({
  name: z.string().trim().min(1).max(160),
  shortCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{2,12}$/),
  color: z.enum(["red", "blue", "green", "amber", "purple"]),
  documentPrefix: z.string().trim().max(20).default(""),
  companyName: z.string().trim().max(300).default(""),
  taxId: z.string().trim().max(200).default(""),
  addressLines: z.string().max(2000).default(""),
  phone: z.string().trim().max(120).default(""),
  email: z.string().trim().max(320).default(""),
  website: z.string().trim().max(500).default(""),
});

export async function createLegalEntity(_prev: string | undefined, formData: FormData): Promise<string | undefined> {
  const admin = await requireSession();
  const parsed = legalEntitySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return "invalid";
  try {
    await db.insert(legalEntities).values({
      companyId: admin.companyId,
      ...parsed.data,
      companyName: parsed.data.companyName || parsed.data.name,
    });
  } catch {
    return "invalid";
  }
  revalidatePath("/settings");
  revalidatePath("/orders");
  return undefined;
}

/** Reads the profile row's current logo path, or "" when no row exists yet. */
async function currentLogoPath(companyId: number, legalEntityId?: number): Promise<{ exists: boolean; logoPath: string }> {
  if (legalEntityId) {
    const entity = await getLegalEntity(companyId, legalEntityId);
    return { exists: Boolean(entity), logoPath: entity?.logoPath ?? "" };
  }
  const row = await db
    .select({ logoPath: companyProfile.logoPath })
    .from(companyProfile)
    .where(eq(companyProfile.companyId, companyId))
    .limit(1)
    .then(one);
  return { exists: !!row, logoPath: row?.logoPath ?? "" };
}

/**
 * The tenant's own mark for their proforma letterhead. Stored like any
 * other tenant upload (typed, size-capped, quota-counted, company folder);
 * replacing a logo deletes the old file so retired marks do not sit in the
 * volume forever.
 */
export async function uploadCompanyLogo(
  _prev: string | undefined,
  formData: FormData,
): Promise<string | undefined> {
  const admin = await requireSession();
  const legalEntityId = Number(formData.get("legalEntityId")) || undefined;
  const entity = legalEntityId ? await getLegalEntity(admin.companyId, legalEntityId) : undefined;
  if (legalEntityId && !entity) return "invalid";
  const file = formData.get("logo");
  if (!(file instanceof File) || file.size === 0) return "invalid";

  let logoPath: string;
  try {
    logoPath = await saveUploadedImage(admin.companyId, file);
  } catch {
    return "invalid";
  }

  const before = await currentLogoPath(admin.companyId, legalEntityId);
  const legacyBefore = entity ? await currentLogoPath(admin.companyId) : before;
  if (entity) {
    await db.update(legalEntities).set({ logoPath, updatedAt: new Date().toISOString() }).where(eq(legalEntities.id, entity.id));
  }
  if (!entity || entity.isPrimary) {
    if (legacyBefore.exists) {
      await db
        .update(companyProfile)
        .set({ logoPath, updatedAt: new Date().toISOString() })
        .where(eq(companyProfile.companyId, admin.companyId));
    } else {
      await db.insert(companyProfile).values({ companyId: admin.companyId, logoPath });
    }
  }
  if (before.logoPath) await deleteUpload(before.logoPath);

  revalidatePath("/settings");
  revalidatePath("/orders");
  return undefined;
}

export async function removeCompanyLogo(legalEntityId?: number): Promise<void> {
  const admin = await requireSession();
  const entity = legalEntityId ? await getLegalEntity(admin.companyId, legalEntityId) : undefined;
  if (legalEntityId && !entity) return;
  const before = await currentLogoPath(admin.companyId, legalEntityId);
  if (!before.exists || !before.logoPath) return;
  if (entity) {
    await db.update(legalEntities).set({ logoPath: "", updatedAt: new Date().toISOString() }).where(eq(legalEntities.id, entity.id));
  }
  if (!entity || entity.isPrimary) {
    await db
      .update(companyProfile)
      .set({ logoPath: "", updatedAt: new Date().toISOString() })
      .where(eq(companyProfile.companyId, admin.companyId));
  }
  await deleteUpload(before.logoPath);
  revalidatePath("/settings");
  revalidatePath("/orders");
}

/**
 * One beneficiary account as the Settings form submits it. Only the label is
 * required — a half-known account can be saved and finished later; the
 * proforma prints whichever fields exist.
 */
const bankAccountSchema = z.object({
  id: z.coerce.number().int().positive().optional(),
  legalEntityId: z.coerce.number().int().positive().optional(),
  label: z.string().trim().min(1).max(80),
  bankName: z.string().trim().max(120).default(""),
  accountName: z.string().trim().max(160).default(""),
  accountNumber: z.string().trim().max(80).default(""),
  swift: z.string().trim().max(40).default(""),
  bankAddress: z.string().max(500).default(""),
  currency: z
    .string()
    .trim()
    .max(8)
    .transform(canonicalCurrencyCode)
    .default(""),
});

export async function saveBankAccount(
  _prevState: string | undefined,
  formData: FormData,
): Promise<string | undefined> {
  const admin = await requireSession();

  const raw = Object.fromEntries(formData);
  if (!raw.id) delete raw.id; // empty string means "new account", not id 0
  const parsed = bankAccountSchema.safeParse(raw);
  if (!parsed.success) return "invalid";
  const { id, ...data } = parsed.data;

  if (id) {
    // The row may have been deleted from another tab; a silent no-op would
    // close the form and discard what was typed as if it had been saved.
    const target = await db
      .select()
      .from(bankAccounts)
      .where(and(eq(bankAccounts.companyId, admin.companyId), eq(bankAccounts.id, id)))
      .limit(1)
      .then(one);
    if (!target) {
      revalidatePath("/settings");
      return "missing";
    }
    data.legalEntityId = target.legalEntityId ?? undefined;
    if (target.trackBalance && (data.label !== target.label || data.currency !== target.currency)) {
      return "managed";
    }
    await db
      .update(bankAccounts)
      .set(data)
      .where(and(eq(bankAccounts.companyId, admin.companyId), eq(bankAccounts.id, id)));
  } else {
    const legalEntityId = await resolveLegalEntityId(admin.companyId, data.legalEntityId);
    if (!legalEntityId) return "invalid";
    data.legalEntityId = legalEntityId;
    // Seeded cash placeholders do not take the invoice default away from the
    // first beneficiary account the admin registers for this issuer.
    const existing = await db
      .select({ isDefault: bankAccounts.isDefault })
      .from(bankAccounts)
      .where(and(eq(bankAccounts.companyId, admin.companyId), eq(bankAccounts.legalEntityId, legalEntityId)));
    await db
      .insert(bankAccounts)
      .values({ ...data, companyId: admin.companyId, isDefault: !existing.some((account) => account.isDefault) });
  }

  revalidatePath("/settings");
  revalidatePath("/orders");
  return undefined;
}

export async function setDefaultBankAccount(id: number) {
  const admin = await requireSession();
  // One transaction: a crash between the two updates would leave no default.
  await db.transaction(async (tx) => {
    const target = await tx
      .select()
      .from(bankAccounts)
      .where(and(eq(bankAccounts.companyId, admin.companyId), eq(bankAccounts.id, id)))
      .limit(1)
      .then(one);
    if (!target) return;
    await tx
      .update(bankAccounts)
      .set({ isDefault: false })
      .where(target.legalEntityId ? and(eq(bankAccounts.companyId, admin.companyId), eq(bankAccounts.legalEntityId, target.legalEntityId)) : eq(bankAccounts.companyId, admin.companyId));
    await tx
      .update(bankAccounts)
      .set({ isDefault: true })
      .where(and(eq(bankAccounts.companyId, admin.companyId), eq(bankAccounts.id, id)));
  });
  revalidatePath("/settings");
  revalidatePath("/orders");
}

export async function deleteBankAccount(id: number) {
  const admin = await requireSession();
  await db.transaction(async (tx) => {
    const target = await tx
      .select()
      .from(bankAccounts)
      .where(and(eq(bankAccounts.companyId, admin.companyId), eq(bankAccounts.id, id)))
      .limit(1)
      .then(one);
    if (!target || target.trackBalance) return;

    // Orders that pointed here fall back to the default account; done by hand
    // rather than trusting the FK's SET NULL, so it holds on any database.
    await tx
      .update(orders)
      .set({ bankAccountId: null })
      .where(and(eq(orders.companyId, admin.companyId), eq(orders.bankAccountId, id)));
    await tx
      .delete(bankAccounts)
      .where(and(eq(bankAccounts.companyId, admin.companyId), eq(bankAccounts.id, id)));

    // Never leave the remaining accounts without a default.
    if (target.isDefault) {
      const [next] = await tx
        .select({ id: bankAccounts.id })
        .from(bankAccounts)
        .where(target.legalEntityId ? and(eq(bankAccounts.companyId, admin.companyId), eq(bankAccounts.legalEntityId, target.legalEntityId)) : eq(bankAccounts.companyId, admin.companyId))
        .limit(1);
      if (next) {
        await tx
          .update(bankAccounts)
          .set({ isDefault: true })
          .where(eq(bankAccounts.id, next.id));
      }
    }
  });

  revalidatePath("/settings");
  revalidatePath("/orders");
}

/** Pull today's rates now, rather than waiting for the six-hour cycle. */
export async function refreshRatesNow(): Promise<
  { ok: true; source: string } | { ok: false; error: string }
> {
  const admin = await requireSession();
  const { refreshExchangeRates } = await import("@/lib/forex");
  const result = await refreshExchangeRates(admin.companyId);
  if (result.ok) {
    revalidatePath("/settings");
    revalidatePath("/orders");
    return { ok: true, source: result.source };
  }
  return { ok: false, error: result.error };
}
