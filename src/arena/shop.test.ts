import { describe, expect, it } from 'vitest';
import { fitSelection, maxGoods, offersForSession, shopItems, shopLines, shopTotal, withStock } from './shop.ts';
import type { ShopOffer, ShopOffers } from './types.ts';

const NOW = Date.parse('2030-01-10T12:00:00Z');
const offer = (p: Partial<ShopOffer> = {}): ShopOffer => ({
  product_id: 'p1', title: 'Red', description: '', image_url: null, max_per_order: 3,
  variants: [{ id: 'v1', title: '0.75', price_minor: 9000, available: 5 }, { id: 'v2', title: '1.5', price_minor: 15000, available: 1 }],
  sessions: [{ session_id: 's1', order_until: '2030-01-10T13:00:00Z' }], ...p,
});
const offers = (...items: ShopOffer[]): ShopOffers => ({ age_gate_min_age: 18, currency: 'ILS', items });

describe('offersForSession', () => {
  it('keeps the goods of this session until order_until', () => {
    expect(offersForSession(offers(offer()), 's1', 'ILS', NOW)?.items).toHaveLength(1);
    expect(offersForSession(offers(offer()), 's2', 'ILS', NOW)).toBeNull();
    expect(offersForSession(offers(offer()), 's1', 'ILS', Date.parse('2030-01-10T13:00:00Z'))).toBeNull();
  });
  it('drops sold-out variants, products without any, and another currency', () => {
    const o = offer({ variants: [{ id: 'v1', title: 'a', price_minor: 1, available: 0 }, { id: 'v2', title: 'b', price_minor: 1, available: 2 }] });
    expect(offersForSession(offers(o), 's1', 'ILS', NOW)?.items[0].variants.map((v) => v.id)).toEqual(['v2']);
    expect(offersForSession(offers({ ...o, variants: [o.variants[0]] }), 's1', 'ILS', NOW)).toBeNull();
    expect(offersForSession(offers(offer()), 's1', 'EUR', NOW)).toBeNull();
    expect(offersForSession(null, 's1', 'ILS', NOW)).toBeNull();
  });
});

describe('selection', () => {
  it('shares max_per_order between the variants and respects the stock', () => {
    const o = offer();
    expect(maxGoods(o, o.variants[0], {})).toBe(3);
    expect(maxGoods(o, o.variants[1], {})).toBe(1);
    expect(maxGoods(o, o.variants[0], { v2: 1 })).toBe(2);
    expect(fitSelection(offers(o), { v1: 9, v2: 1, gone: 2 })).toEqual({ v1: 3 });
    expect(fitSelection(null, { v1: 1 })).toEqual({});
  });
  it('makes the lines, the total and shop_items; the default variant has no name', () => {
    const o = offer({ variants: [{ id: 'v1', title: 'Default Title', price_minor: 9000, available: 5 }] });
    const lines = shopLines(offers(o), { v1: 2 });
    expect(lines).toEqual([{ variantId: 'v1', title: 'Red', quantity: 2, unitPrice: 9000 }]);
    expect(shopTotal(lines)).toBe(18000);
    expect(shopItems('s1', lines)).toEqual([{ session_id: 's1', variant_id: 'v1', qty: 2 }]);
  });
  it('takes the stock of a shop.out_of_stock answer', () => {
    const next = withStock(offers(offer()), { items: [{ variant_id: 'v1', requested: 3, available: 1 }] });
    expect(next!.items[0].variants.map((v) => v.available)).toEqual([1, 1]);
    expect(withStock(offers(offer()), null)!.items[0].variants[0].available).toBe(5);
  });
});
