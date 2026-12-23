/**
 * Shop goods a buyer may add to a ticket order (platform spec 71): the
 * `shop_offers` block of the live event detail. Pure rules, no markup and no
 * site words. The platform checks and prices everything again on start.
 */
import type { CheckoutShopItem, ShopOffer, ShopOffers, ShopOfferVariant } from './types.ts';

/** Chosen quantities by variant id. */
export type ShopSelection = Record<string, number>;

export interface ShopLine {
  variantId: string;
  title: string;
  quantity: number;
  unitPrice: number;
}

/** The goods of one session: still orderable (`order_until`) and in stock. Null when there are none. */
export function offersForSession(offers: ShopOffers | null | undefined, sessionId: string, currency: string, now = Date.now()): ShopOffers | null {
  if (!offers || offers.currency !== currency) return null;
  const items: ShopOffer[] = [];
  for (const o of offers.items ?? []) {
    if (o.max_per_order <= 0) continue;
    if (!o.sessions.some((s) => s.session_id === sessionId && Date.parse(s.order_until) > now)) continue;
    const variants = o.variants.filter((v) => v.available > 0);
    if (variants.length) items.push({ ...o, variants });
  }
  return items.length ? { ...offers, items } : null;
}

/** The variant's own name; empty for the single default variant of a product. */
export function variantLabel(title: string): string {
  const s = title.trim();
  return s === 'Default Title' ? '' : s;
}

/** Most pieces of a variant: its stock, and `max_per_order` shared by all variants of the product. */
export function maxGoods(offer: ShopOffer, variant: ShopOfferVariant, chosen: ShopSelection): number {
  const others = offer.variants.reduce((n, v) => n + (v.id === variant.id ? 0 : (chosen[v.id] ?? 0)), 0);
  return Math.max(0, Math.min(variant.available, offer.max_per_order - others));
}

/** The selection that the offers still allow: vanished goods go, quantities are cut to the limits. */
export function fitSelection(offers: ShopOffers | null, chosen: ShopSelection): ShopSelection {
  const out: ShopSelection = {};
  for (const o of offers?.items ?? []) {
    let left = o.max_per_order;
    for (const v of o.variants) {
      const n = Math.min(chosen[v.id] ?? 0, v.available, left);
      if (n > 0) {
        out[v.id] = n;
        left -= n;
      }
    }
  }
  return out;
}

export function shopLines(offers: ShopOffers | null, chosen: ShopSelection): ShopLine[] {
  const lines: ShopLine[] = [];
  for (const o of offers?.items ?? []) {
    for (const v of o.variants) {
      const quantity = chosen[v.id] ?? 0;
      if (quantity > 0) lines.push({ variantId: v.id, title: [o.title, variantLabel(v.title)].filter(Boolean).join(' · '), quantity, unitPrice: v.price_minor });
    }
  }
  return lines;
}

export function shopTotal(lines: ShopLine[]): number {
  return lines.reduce((n, l) => n + l.unitPrice * l.quantity, 0);
}

/** `shop_items` of checkout/start. The platform wants the pickup session on every line and calls the quantity `qty`. */
export function shopItems(sessionId: string, lines: ShopLine[]): CheckoutShopItem[] {
  return lines.map((l) => ({ session_id: sessionId, variant_id: l.variantId, qty: l.quantity }));
}

/** Offers with the stock a 409 shop.out_of_stock names in `details.items`. */
export function withStock(offers: ShopOffers | null, details: Record<string, unknown> | null): ShopOffers | null {
  if (!offers || !Array.isArray(details?.items)) return offers;
  const stock = new Map<string, number>();
  for (const i of details.items as { variant_id?: unknown; available?: unknown }[]) {
    if (typeof i?.variant_id === 'string' && typeof i.available === 'number') stock.set(i.variant_id, i.available);
  }
  return {
    ...offers,
    items: offers.items.map((o) => ({ ...o, variants: o.variants.map((v) => ({ ...v, available: stock.get(v.id) ?? v.available })) })),
  };
}
