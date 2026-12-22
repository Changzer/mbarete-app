import { getTranslations } from "next-intl/server";
import { getCategories, getProducts, getImageDetailsByProduct } from "@/lib/queries/catalog";
import { currentProductThumbPath } from "@/lib/queries/current-thumb";
import { getContactsByType } from "@/lib/queries/contacts";
import { getExchangeRates } from "@/lib/queries/orders";
import { getLatestCompanyFreightQuotes } from "@/lib/queries/freight";
import { getLegalEntities } from "@/lib/queries/legal-entities";
import { localizeField } from "@/lib/localize";
import type { Locale } from "@/i18n/routing";
import { OrderBuilder, type BuilderProduct } from "@/components/orders/order-builder";
import { requireUser, requireModulePage } from "@/lib/authz";

export default async function NewOrderPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const _mbUser = await requireUser();
  const { companyId } = _mbUser;
  await requireModulePage(_mbUser, "orders");
  const { locale } = await params;
  const t = await getTranslations("orders");

  const [products, categories, clients, suppliers, rates, freightQuotes, legalEntities] = await Promise.all([
    getProducts(companyId, { activeOnly: true }),
    getCategories(companyId),
    getContactsByType(companyId, "client"),
    getContactsByType(companyId, "supplier"),
    getExchangeRates(companyId),
    getLatestCompanyFreightQuotes(companyId),
    getLegalEntities(companyId, true),
  ]);
  const imagesByProduct = await getImageDetailsByProduct(products.map((p) => p.id));

  const categoryMap = new Map(categories.map((c) => [c.id, c]));

  const builderProducts: BuilderProduct[] = await Promise.all(products.map(async (p) => {
    const cat = categoryMap.get(p.categoryId);
    return {
      id: p.id,
      sku: p.sku,
      name: localizeField(locale as Locale, p.nameEn, p.nameZh),
      categoryId: p.categoryId,
      categoryName: cat ? localizeField(locale as Locale, cat.nameEn, cat.nameZh) : "",
      thumbPath: await currentProductThumbPath(p, imagesByProduct.get(p.id) ?? []),
      supplierId: p.supplierId,
      price: p.price,
      supplierVatPct: p.supplierVatPct,
      sellPrice: p.sellPrice,
      sellCurrency: p.sellCurrency || p.currency,
      currency: p.currency,
      moq: p.moq,
      qtyPerBox: p.qtyPerBox,
      weightKg: p.weightKg,
      cbm: p.cbm,
      dimensionSource: p.dimensionSource,
    };
  }));

  const builderCategories = categories.map((c) => ({
    id: c.id,
    name: localizeField(locale as Locale, c.nameEn, c.nameZh),
  }));

  // Only suppliers that can actually return a product from this list.
  const supplierIdsInList = new Set(builderProducts.map((p) => p.supplierId));
  const builderSuppliers = suppliers
    .filter((s) => supplierIdsInList.has(s.id))
    .map((s) => ({
      id: s.id,
      name: localizeField(locale as Locale, s.companyName, s.companyNameZh),
    }));

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <h1 className="mb-6 text-[23px] font-extrabold tracking-tight text-ink">{t("newOrder")}</h1>
      <OrderBuilder
        mode="create"
        products={builderProducts}
        categories={builderCategories}
        suppliers={builderSuppliers}
        clients={clients}
        rates={rates}
        freightQuotes={freightQuotes}
        legalEntities={legalEntities}
      />
    </div>
  );
}
