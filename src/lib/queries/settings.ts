import { db, one } from "@/db";
import { companyProfile, bankAccounts, shippingRates } from "@/db/schema";
import { eq, desc, asc, and } from "drizzle-orm";
import { getLegalEntity, legalEntityProfile } from "@/lib/queries/legal-entities";

export type CompanyProfile = typeof companyProfile.$inferSelect;
export type BankAccount = typeof bankAccounts.$inferSelect;

/** The vendor block for a proforma. Empty strings until Settings is filled in. */
export async function getCompanyProfile(companyId: number, legalEntityId?: number | null): Promise<CompanyProfile> {
  if (legalEntityId) {
    const entity = await getLegalEntity(companyId, legalEntityId);
    if (entity) return legalEntityProfile(entity, companyId);
  }
  const row = await db
    .select()
    .from(companyProfile)
    .where(eq(companyProfile.companyId, companyId))
    .limit(1)
    .then(one);
  return (
    row ?? {
      companyId,
      companyName: "",
      addressLines: "",
      phone: "",
      email: "",
      website: "",
      taxId: "",
      logoPath: "",
      bankName: "",
      bankAccountName: "",
      bankAccountNumber: "",
      bankSwift: "",
      bankAddress: "",
      paymentTerms: "",
      incoterms: "",
      validityDays: 30,
      footerNote: "",
      functionalCurrency: "",
      updatedAt: "",
    }
  );
}

/** All registered accounts, the default first so pickers can lead with it. */
export async function getBankAccounts(companyId: number, legalEntityId?: number | null): Promise<BankAccount[]> {
  return db
    .select()
    .from(bankAccounts)
    .where(legalEntityId ? and(eq(bankAccounts.companyId, companyId), eq(bankAccounts.legalEntityId, legalEntityId)) : eq(bankAccounts.companyId, companyId))
    .orderBy(desc(bankAccounts.isDefault), asc(bankAccounts.id));
}

export { resolveProformaBank, type ProformaBank } from "@/lib/proforma-bank";

/** Every shipping estimate ever recorded, newest first: the log the settings page shows. */
export async function getShippingRates(companyId: number) {
  return db
    .select()
    .from(shippingRates)
    .where(eq(shippingRates.companyId, companyId))
    .orderBy(desc(shippingRates.effectiveFrom), desc(shippingRates.id));
}
