/**
 * What any AWS Price List offer file needs, shared by the extractors of every AWS price list target.
 * Not a target's extractor: nothing in src/extractors/shared/ is loaded by the Keeper.
 *
 * An offer file holds `products` (SKU, product family, attributes) and `terms.OnDemand`, which gives each
 * SKU's on-demand price dimensions. The Keeper passes the region index first and then the region files it
 * links to; a page without `products` (the index) has no products.
 */
import { z } from "zod";
import type { FetchedPage, Row } from "../contract.ts";

export const PriceDimensionSchema = z.looseObject({
  unit: z.string(),
  description: z.string().optional(),
  pricePerUnit: z.looseObject({ USD: z.string().optional() }),
});
export type PriceDimension = z.infer<typeof PriceDimensionSchema>;

export const OfferTermSchema = z.looseObject({ priceDimensions: z.record(z.string(), PriceDimensionSchema) });

export const OfferSchema = z.looseObject({
  products: z.record(z.string(), z.unknown()),
  terms: z.looseObject({ OnDemand: z.record(z.string(), z.record(z.string(), OfferTermSchema)).optional() }),
});
export type Offer = z.infer<typeof OfferSchema>;

/** The part of a product every offer file has; each extractor reads its own attributes from `attributes`. */
export const OfferProductSchema = z.looseObject({
  sku: z.string(),
  productFamily: z.string().optional(),
  attributes: z.looseObject({}),
});

export const OfferAttributesSchema = z.looseObject({
  servicename: z.string().optional(),
  servicecode: z.string().optional(),
  regionCode: z.string().optional(),
  usagetype: z.string().optional(),
});

function nonEmpty(value: string | undefined): string | undefined {
  const text = value?.trim();
  return text ? text : undefined;
}

/** One product of an offer file with its on-demand price dimensions and the URL of the page it came from. */
export type OfferProduct = {
  sku: string;
  productFamily: string | undefined;
  attributes: Record<string, unknown>;
  dimensions: PriceDimension[];
  sourceUrl: string;
};

/** Every on-demand price dimension of a SKU, across all its on-demand terms. */
export function onDemandDimensions(offer: Offer, sku: string): PriceDimension[] {
  const terms = Object.values(offer.terms.OnDemand?.[sku] ?? {});
  return terms.flatMap((term) => Object.values(term.priceDimensions));
}

/** A dimension's USD price per unit, or null when it has none or it is not a finite number. */
export function usdPerUnit(dimension: PriceDimension): number | null {
  const raw = dimension.pricePerUnit.USD;
  if (raw === undefined || raw.trim() === "") return null;
  const usd = Number(raw);
  return Number.isFinite(usd) ? usd : null;
}

/** The attributes every standard offer product carries: the fields an offer-row target reads. */
const StandardAttributesSchema = z.looseObject({
  servicename: z.string().optional(),
  servicecode: z.string().optional(),
  regionCode: z.string().optional(),
  usagetype: z.string().optional(),
});

function nonEmptyText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

/**
 * One row per product and on-demand price dimension for an offer file whose rows carry the standard
 * service, sku, region, usage_type, unit, description and price_usd fields. A product or dimension
 * missing any of them is left out.
 */
export function standardOfferRows(pages: readonly FetchedPage[], seenDate: string): Row[] {
  const rows: Row[] = [];
  for (const product of offerProducts(pages)) {
    const parsed = StandardAttributesSchema.safeParse(product.attributes);
    if (!parsed.success) continue;
    const attributes = parsed.data;
    const service = nonEmptyText(attributes.servicename) ?? nonEmptyText(attributes.servicecode);
    const region = nonEmptyText(attributes.regionCode);
    const usageType = nonEmptyText(attributes.usagetype);
    const sku = nonEmptyText(product.sku);
    if (service === undefined || region === undefined || usageType === undefined || sku === undefined) continue;
    for (const dimension of product.dimensions) {
      const unit = nonEmptyText(dimension.unit);
      const description = nonEmptyText(dimension.description);
      const price = usdPerUnit(dimension);
      if (unit === undefined || description === undefined || price === null) continue;
      rows.push({
        service,
        sku,
        region,
        usage_type: usageType,
        unit,
        description,
        price_usd: price,
        source_url: product.sourceUrl,
        seen_date: seenDate,
      });
    }
  }
  return rows;
}

/**
 * Every product of every offer page, in page and file order, with its on-demand price dimensions. Pages
 * that are not offer files (the region index) and products without a SKU and attributes are skipped.
 */
export function offerProducts(pages: readonly FetchedPage[]): OfferProduct[] {
  const products: OfferProduct[] = [];
  for (const page of pages) {
    const offer = OfferSchema.safeParse(JSON.parse(page.body));
    if (!offer.success) continue;
    for (const raw of Object.values(offer.data.products)) {
      const product = OfferProductSchema.safeParse(raw);
      if (!product.success) continue;
      const { sku, productFamily, attributes } = product.data;
      products.push({ sku, productFamily, attributes, dimensions: onDemandDimensions(offer.data, sku), sourceUrl: page.url });
    }
  }
  return products;
}

type RowFields = Pick<Row, "service" | "sku" | "region" | "usage_type">;

/** The row fields a product's attributes supply, or null when any of them is missing. */
function rowFields(product: OfferProduct): RowFields | null {
  const parsed = OfferAttributesSchema.safeParse(product.attributes);
  if (!parsed.success) return null;
  const { servicename, servicecode, regionCode, usagetype } = parsed.data;
  const service = nonEmpty(servicename) ?? nonEmpty(servicecode);
  const sku = nonEmpty(product.sku);
  const region = nonEmpty(regionCode);
  const usageType = nonEmpty(usagetype);
  if (service === undefined || sku === undefined || region === undefined || usageType === undefined) return null;
  return { service, sku, region, usage_type: usageType };
}

/** The row for one price dimension of a product, or null when the dimension is incomplete. */
function dimensionRow(fields: RowFields, product: OfferProduct, dimension: PriceDimension, seenDate: string): Row | null {
  const unit = nonEmpty(dimension.unit);
  const description = nonEmpty(dimension.description);
  const price = usdPerUnit(dimension);
  if (unit === undefined || description === undefined || price === null) return null;
  return { ...fields, unit, description, price_usd: price, source_url: product.sourceUrl, seen_date: seenDate };
}

/**
 * One row per offer product and on-demand price dimension, with the common AWS price list fields.
 * Products or dimensions missing any required field or a finite USD price are left out.
 */
export function offerPriceRows(pages: readonly FetchedPage[], seenDate: string): Row[] {
  const rows: Row[] = [];
  for (const product of offerProducts(pages)) {
    const fields = rowFields(product);
    if (fields === null) continue;
    for (const dimension of product.dimensions) {
      const row = dimensionRow(fields, product, dimension, seenDate);
      if (row !== null) rows.push(row);
    }
  }
  return rows;
}
