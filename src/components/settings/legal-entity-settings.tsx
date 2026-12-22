"use client";

import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { CompanyLogoCard } from "@/components/settings/company-logo-card";
import { CompanyProfileForm } from "@/components/settings/company-profile-form";
import { createLegalEntity } from "@/lib/actions/settings";
import type { CompanyProfile } from "@/lib/queries/settings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const COLORS = { red: "#b64b3c", blue: "#356aa0", green: "#39775a", amber: "#a56b19", purple: "#76539b" };

export type EntitySettings = {
  entity: { id: number; name: string; shortCode: string; color: keyof typeof COLORS; isPrimary: boolean };
  profile: CompanyProfile;
};

export function LegalEntitySettings({ entities, currencies }: { entities: EntitySettings[]; currencies: string[] }) {
  const t = useTranslations("company");
  const common = useTranslations("common");
  const [selectedId, setSelectedId] = useState(entities[0]?.entity.id ?? 0);
  const selected = entities.find((item) => item.entity.id === selectedId) ?? entities[0];
  const [error, action, pending] = useActionState(createLegalEntity, undefined);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-sub">{t("entitiesHelp")}</p>
      <div className="flex flex-wrap gap-2" data-testid="legal-entity-tabs">
        {entities.map(({ entity }) => (
          <button
            key={entity.id}
            type="button"
            onClick={() => setSelectedId(entity.id)}
            aria-pressed={selected?.entity.id === entity.id}
            data-testid={`legal-entity-tab-${entity.id}`}
            className={`focus-ring inline-flex min-h-10 items-center gap-2 rounded-full border px-3 text-[12px] font-semibold ${selected?.entity.id === entity.id ? "border-action-chrome bg-action-soft text-action-chrome" : "border-line text-ink"}`}
          >
            <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: COLORS[entity.color] }} />
            {entity.name}
          </button>
        ))}
      </div>
      {selected ? (
        <div key={selected.entity.id} className="flex flex-col gap-4">
          <CompanyLogoCard logoPath={selected.profile.logoPath} legalEntityId={selected.entity.id} />
          <CompanyProfileForm profile={selected.profile} currencies={currencies} legalEntityId={selected.entity.id} />
        </div>
      ) : null}
      <details className="rounded-[12px] border border-line bg-surface" data-testid="add-legal-entity">
        <summary className="min-h-12 cursor-pointer px-4 py-3 text-sm font-semibold text-ink">{t("addEntity")}</summary>
        <form action={action} className="grid grid-cols-1 gap-3 border-t border-line p-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5"><Label htmlFor="entity-name">{t("entityName")}</Label><Input id="entity-name" name="name" required maxLength={160} /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="entity-code">{t("entityShortCode")}</Label><Input id="entity-code" name="shortCode" required maxLength={12} placeholder="MB" /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="entity-prefix">{t("entityDocumentPrefix")}</Label><Input id="entity-prefix" name="documentPrefix" maxLength={20} placeholder="MB-PI-" /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="entity-color">{t("entityColor")}</Label><select id="entity-color" name="color" className="h-9 rounded-md border border-line bg-surface px-2 text-sm"><option value="red">Red</option><option value="blue">Blue</option><option value="green">Green</option><option value="amber">Amber</option><option value="purple">Purple</option></select></div>
          <div className="flex flex-col gap-1.5 sm:col-span-2"><Label htmlFor="entity-company-name">{t("companyName")}</Label><Input id="entity-company-name" name="companyName" required maxLength={300} data-testid="entity-company-name" /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="entity-tax-id">{t("taxId")}</Label><Input id="entity-tax-id" name="taxId" maxLength={200} data-testid="entity-tax-id" /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="entity-phone">{t("phone")}</Label><Input id="entity-phone" name="phone" maxLength={120} /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="entity-email">{t("email")}</Label><Input id="entity-email" name="email" type="email" maxLength={320} /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="entity-website">{t("website")}</Label><Input id="entity-website" name="website" maxLength={500} /></div>
          <div className="flex flex-col gap-1.5 sm:col-span-2"><Label htmlFor="entity-address">{t("address")}</Label><Textarea id="entity-address" name="addressLines" rows={3} maxLength={2000} data-testid="entity-address" /></div>
          <div className="flex items-center gap-3 sm:col-span-2"><Button type="submit" disabled={pending} data-testid="legal-entity-save">{common("save")}</Button>{error ? <span role="alert" className="text-xs text-danger">{t("entityInvalid")}</span> : null}</div>
        </form>
      </details>
    </div>
  );
}
