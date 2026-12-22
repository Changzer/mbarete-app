import { and, asc, desc, eq } from "drizzle-orm";
import { db, one } from "@/db";
import { legalEntities, companies, companyProfile } from "@/db/schema";

export type LegalEntity = typeof legalEntities.$inferSelect;

export async function getLegalEntities(companyId: number, activeOnly = false): Promise<LegalEntity[]> {
  let rows = await db
    .select()
    .from(legalEntities)
    .where(eq(legalEntities.companyId, companyId))
    .orderBy(desc(legalEntities.isPrimary), asc(legalEntities.id));
  if (rows.length === 0) {
    const [workspace, profile] = await Promise.all([
      db.select({ name: companies.name }).from(companies).where(eq(companies.id, companyId)).limit(1).then(one),
      db.select().from(companyProfile).where(eq(companyProfile.companyId, companyId)).limit(1).then(one),
    ]);
    if (workspace) {
      await db.insert(legalEntities).values({
        companyId,
        name: profile?.companyName || workspace.name,
        shortCode: `C${companyId}`,
        color: "red",
        isPrimary: true,
        companyName: profile?.companyName ?? "",
        addressLines: profile?.addressLines ?? "",
        phone: profile?.phone ?? "",
        email: profile?.email ?? "",
        website: profile?.website ?? "",
        taxId: profile?.taxId ?? "",
        logoPath: profile?.logoPath ?? "",
        paymentTerms: profile?.paymentTerms ?? "",
        incoterms: profile?.incoterms ?? "",
        validityDays: profile?.validityDays ?? 30,
        footerNote: profile?.footerNote ?? "",
        functionalCurrency: profile?.functionalCurrency ?? "",
      }).onConflictDoNothing();
      rows = await db.select().from(legalEntities).where(eq(legalEntities.companyId, companyId)).orderBy(desc(legalEntities.isPrimary), asc(legalEntities.id));
    }
  }
  return activeOnly ? rows.filter((entity) => entity.active) : rows;
}

export async function getLegalEntity(companyId: number, id: number): Promise<LegalEntity | undefined> {
  return db
    .select()
    .from(legalEntities)
    .where(and(eq(legalEntities.companyId, companyId), eq(legalEntities.id, id)))
    .limit(1)
    .then(one);
}

export async function primaryLegalEntity(companyId: number): Promise<LegalEntity | undefined> {
  const rows = await getLegalEntities(companyId);
  return rows.find((entity) => entity.isPrimary) ?? rows[0];
}

export async function resolveLegalEntityId(companyId: number, requested?: number | null): Promise<number | null> {
  if (requested !== undefined && requested !== null) {
    const entity = await getLegalEntity(companyId, requested);
    return entity?.active ? entity.id : null;
  }
  return (await primaryLegalEntity(companyId))?.id ?? null;
}

export function legalEntityProfile(entity: LegalEntity, companyId = entity.companyId) {
  return {
    companyId,
    companyName: entity.companyName,
    addressLines: entity.addressLines,
    phone: entity.phone,
    email: entity.email,
    website: entity.website,
    taxId: entity.taxId,
    logoPath: entity.logoPath,
    bankName: "",
    bankAccountName: "",
    bankAccountNumber: "",
    bankSwift: "",
    bankAddress: "",
    paymentTerms: entity.paymentTerms,
    incoterms: entity.incoterms,
    validityDays: entity.validityDays,
    footerNote: entity.footerNote,
    functionalCurrency: entity.functionalCurrency,
    updatedAt: entity.updatedAt,
  };
}
