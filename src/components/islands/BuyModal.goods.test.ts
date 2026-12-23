// @vitest-environment jsdom
/** The goods step of the purchase modal. The platform is mocked: nothing reaches the network. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, type Component } from 'svelte';
import BuyModal from './BuyModal.svelte';
import en from '../../i18n/en.json';
import he from '../../i18n/he.json';
import ru from '../../i18n/ru.json';
import { nav } from '../../lib/purchase.ts';
import * as analytics from '../../scripts/analytics.ts';

const tier = { id: 't1', name: 'Ticket', pricing_mode: 'fixed', price_amount: 29000, currency: 'ILS', pwyw_min: null, pwyw_max: null, capacity: 100, sale_window_start: null, sale_window_end: null, sort_order: 0, current_price: 29000, next_price_change_at: null, is_open: true, available: 50, is_addon: false };
const session = { id: 's1', start_at: '2030-11-21T18:30:00Z', end_at: '2030-11-21T21:30:00Z', sales_end_at: '2030-11-21T18:30:00Z', doors_open_at: null, capacity_total: 100, status: 'scheduled', buyer_fields: [], service_fee_percent: '0', promo_codes_available: true, consent: { required: false }, marketing_optin: { enabled: false }, timezone: 'Asia/Jerusalem', sales_state: 'open', tiers: [tier], poster_media_id: null, poster_url: null };

function shopOffers(p: Record<string, unknown> = {}, item: Record<string, unknown> = {}) {
  return {
    age_gate_min_age: null, currency: 'ILS',
    items: [{
      product_id: 'p1', title: 'Red wine', description: 'Dry', image_url: '/v1/media-files/m1?sig=1', max_per_order: 2,
      variants: [{ id: 'v1', title: 'Default Title', price_minor: 9000, available: 5 }],
      sessions: [{ session_id: 's1', order_until: '2030-11-21T10:00:00Z' }], ...item,
    }], ...p,
  };
}

type Call = { url: string; headers: Record<string, string>; body: any; cache?: string };
let calls: Call[];
let offers: unknown;
let eventStatus: number;
let start: (n: number) => Response;
let component: ReturnType<typeof mount> | null = null;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const refusal = (code: string, status: number, details?: unknown) => json({ error: { code, message: 'x', details } }, status);
const ok = () => json({ checkout_token: 'ct', redirect_url: 'https://pay.test/1', expires_at: 'x', pricing: { total: 29000 } }, 201);

beforeEach(() => {
  calls = [];
  offers = shopOffers();
  eventStatus = 200;
  start = ok;
  sessionStorage.clear();
  document.body.innerHTML = '<button data-vino-buy data-session="s1" id="buy">Buy</button><div id="root"></div>';
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, headers: (init.headers ?? {}) as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : null, cache: init.cache });
    if (url.includes('checkout/start')) return start(starts().length);
    if (url.includes('/funnel')) return new Response(null, { status: 204 });
    if (url.includes('/events/e1')) return json({ event: { id: 'e1', sessions: [session], shop_offers: offers } }, eventStatus);
    throw new Error(`unexpected ${url}`);
  });
  vi.spyOn(nav, 'go').mockImplementation(() => {});
});
afterEach(() => {
  if (component) unmount(component);
  component = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const starts = () => calls.filter((c) => c.url.includes('checkout/start'));
const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const text = (sel: string) => $(sel).textContent!.replace(/\s+/g, ' ').trim();
const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
  flushSync();
};
const press = async (sel: string) => {
  $<HTMLElement>(sel).click();
  await settle();
};
const PRIMARY = '.vino-modal-btn-primary';
const PLUS = '.vino-goods-variant .vino-qty-btn:last-child';
const MINUS = '.vino-goods-variant .vino-qty-btn:first-child';

async function open(strings: unknown = en.modal, lang = 'en') {
  component = mount(BuyModal as unknown as Component<Record<string, unknown>>, {
    target: document.getElementById('root')!,
    props: { t: strings, lang, intl: 'en-GB', eventId: 'e1', eventName: 'Event', eventPath: '/event/e/', sessions: [session], apiBase: 'https://api.test', feedToken: 'tok', returnUrl: 'https://site.test/order-status/', sessionId: 's1' },
  });
  flushSync();
  await press('#buy');
}
async function toGoods() {
  await open();
  for (const [id, v] of [['fullname', 'Anna Cohen'], ['phone', '+972501234567'], ['email', 'anna@example.com']]) {
    const el = $<HTMLInputElement>(`#vino-field-${id}`);
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  flushSync();
  await press(PRIMARY);
}

describe('BuyModal goods step', () => {
  it('comes after the details; goods are in the totals and in checkout/start', async () => {
    await toGoods();
    expect(text('#vino-modal-title')).toBe('Add to your order');
    expect(starts()).toHaveLength(0);
    expect($<HTMLImageElement>('.vino-goods-img').src).toBe('https://api.test/v1/media-files/m1?sig=1');
    expect(document.querySelector('#vino-booking-modal [style]')).toBeNull();
    expect(text('.vino-goods-variant')).not.toContain('Default Title');
    await press(PLUS);
    await press(PLUS);
    expect($<HTMLButtonElement>(PLUS).disabled).toBe(true); // max_per_order 2
    expect(text('.vino-goods-total')).toMatch(/^TotalILS 470$/);
    await press(PRIMARY);
    expect(starts()[0].body).toMatchObject({
      ga_items: [{ tier_id: 't1', quantity: 1 }],
      shop_items: [{ session_id: 's1', variant_id: 'v1', qty: 2 }],
      age_confirmed: false,
      expected_total: 47000,
    });
    expect(nav.go).toHaveBeenCalledWith('https://pay.test/1');
  });

  it('stock below max_per_order is the limit', async () => {
    offers = shopOffers({}, { variants: [{ id: 'v1', title: 'Default Title', price_minor: 9000, available: 1 }] });
    await toGoods();
    await press(PLUS);
    expect($<HTMLButtonElement>(PLUS).disabled).toBe(true);
  });

  it('skipping sends the same body as an event without goods', async () => {
    await toGoods();
    await press(PLUS);
    await press('.vino-goods-skip');
    const skipped = starts()[0].body;
    unmount(component!);
    calls = [];
    offers = null;
    await toGoods();
    expect(starts()[0].body).toEqual(skipped);
    expect(skipped).not.toHaveProperty('shop_items');
    expect(skipped).not.toHaveProperty('age_confirmed');
    expect(skipped.expected_total).toBe(29000);
  });

  it.each([
    ['no shop_offers', () => null],
    ['goods of another session', () => shopOffers({}, { sessions: [{ session_id: 's2', order_until: '2030-11-21T10:00:00Z' }] })],
    ['order_until has passed', () => shopOffers({}, { sessions: [{ session_id: 's1', order_until: '2020-01-01T00:00:00Z' }] })],
  ])('no goods step: %s', async (_name, make) => {
    offers = make();
    await open();
    expect(text(PRIMARY)).toBe('PAY NOW');
    unmount(component!);
    await toGoods();
    expect(starts()).toHaveLength(1);
    expect(starts()[0].body).not.toHaveProperty('shop_items');
  });

  it('asks for the age only with goods chosen, and does not pay without it', async () => {
    offers = shopOffers({ age_gate_min_age: 18 });
    await toGoods();
    expect($('.vino-goods-age')).toBeNull();
    await press(PLUS);
    expect(text('.vino-goods-age')).toBe('I am at least 18 years old');
    await press(PRIMARY);
    expect(starts()).toHaveLength(0);
    expect(text('.vino-step-errors')).toBe(en.modal.goods.errors.age);
    await press('.vino-goods-age input');
    await press(PRIMARY);
    expect(starts()[0].body.age_confirmed).toBe(true);
  });

  it('goods whose time runs out while the step is open are removed before PAY', async () => {
    await toGoods();
    await press(PLUS);
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2030-11-21T10:00:01Z'));
    await press(PRIMARY);
    expect(starts()).toHaveLength(0);
    expect(text('.vino-step-errors')).toBe(en.modal.goods.errors.closed);
    await press(PRIMARY);
    expect(starts()[0].body).not.toHaveProperty('shop_items');
  });

  it('out of stock: cuts the quantity, explains it, and PAY uses a new key', async () => {
    start = (n) => (n === 1 ? refusal('shop.out_of_stock', 409, { items: [{ variant_id: 'v1', requested: 2, available: 1 }] }) : ok());
    await toGoods();
    await press(PLUS);
    await press(PLUS);
    await press(PRIMARY);
    expect(text('.vino-step-errors')).toBe(en.modal.goods.errors.stock);
    expect(text('.vino-goods-qty')).toBe('1');
    expect(nav.go).not.toHaveBeenCalled();
    await press(PRIMARY);
    expect(starts()[1].body).toMatchObject({ shop_items: [{ qty: 1 }], expected_total: 38000 });
    expect(starts()[1].headers['Idempotency-Key']).not.toBe(starts()[0].headers['Idempotency-Key']);
  });

  it.each([
    ['shop.invalid_items', 422, 'limit'],
    ['shop.invalid_item', 422, 'item'],
    ['checkout.free_shop_cart_unavailable', 422, 'free'],
    ['checkout.shop_items_changed', 409, 'changed'],
    ['checkout.unavailable', 503, 'check'],
  ] as const)('explains %s and can go on without goods', async (code, status, key) => {
    start = (n) => (n === 1 ? refusal(code, status) : ok());
    await toGoods();
    await press(PLUS);
    await press(PRIMARY);
    expect(text('.vino-step-errors')).toBe(en.modal.goods.errors[key]);
    await press('.vino-goods-skip');
    expect(starts()[1].body).not.toHaveProperty('shop_items');
  });

  it.each(['checkout.shop_items_not_allowed', 'checkout.shop_items_without_ticket'])('%s removes the goods; the next PAY is tickets only', async (code) => {
    start = (n) => (n === 1 ? refusal(code, 422) : ok());
    await toGoods();
    await press(PLUS);
    await press(PRIMARY);
    expect(text('.vino-step-errors')).toBe(en.modal.goods.errors.closed);
    expect($('.vino-goods')).toBeNull();
    await press(PRIMARY);
    expect(starts()[1].body).not.toHaveProperty('shop_items');
    expect(starts()[1].body.expected_total).toBe(29000);
  });

  it('an age the platform asks for and the feed did not name is asked after the refusal', async () => {
    start = (n) => (n === 1 ? refusal('shop.age_confirmation_required', 422, { age_gate_min_age: 18 }) : ok());
    await toGoods();
    await press(PLUS);
    await press(PRIMARY);
    await press('.vino-goods-age input');
    await press(PRIMARY);
    expect(starts()[1].body.age_confirmed).toBe(true);
  });

  it('a changed price of the whole order is confirmed by the next PAY', async () => {
    start = (n) => (n === 1 ? refusal('checkout.price_changed', 409, { expected_total: 38000, actual_total: 39000, currency: 'ILS' }) : ok());
    await toGoods();
    await press(PLUS);
    offers = shopOffers({}, { variants: [{ id: 'v1', title: 'Default Title', price_minor: 10000, available: 5 }] });
    await press(PRIMARY);
    expect(text('.vino-step-errors')).toContain('390');
    expect(text('.vino-goods-total')).toContain('390');
    await press(PRIMARY);
    expect(starts()[1].body.expected_total).toBe(39000);
  });

  it('a changed price the reloaded offers do not explain still shows the total PAY sends, until the cart changes', async () => {
    start = (n) => (n === 1 ? refusal('checkout.price_changed', 409, { expected_total: 38000, actual_total: 39000, currency: 'ILS' }) : ok());
    await toGoods();
    await press(PLUS);
    await press(PRIMARY);
    expect(text('.vino-goods-total')).toBe('TotalILS 390');
    await press('.vino-modal-back-link:not(.vino-goods-skip)');
    expect(text('.vino-goods-total')).toBe('TotalILS 390');
    await press('.vino-modal-field .vino-qty-btn:last-child');
    expect(text('.vino-goods-total')).toBe('TotalILS 670');
    await press(PRIMARY);
    await press(PRIMARY);
    expect(starts()[1].body.expected_total).toBe(67000);
  });

  it('a changed price with goods gone from the reloaded offers does not confirm the old order', async () => {
    start = (n) => (n === 1 ? refusal('checkout.price_changed', 409, { expected_total: 38000, actual_total: 39000, currency: 'ILS' }) : ok());
    await toGoods();
    await press(PLUS);
    offers = null;
    await press(PRIMARY);
    expect(text('.vino-step-errors')).toBe(en.modal.goods.errors.changed);
    await press(PRIMARY);
    expect(starts()[1].body.expected_total).toBe(29000);
    expect(starts()[1].body).not.toHaveProperty('shop_items');
  });

  describe('goods closing', () => {
    const glass = (until = '2030-11-21T15:00:00Z') => ({ product_id: 'p2', title: 'Glass', description: '', image_url: null, max_per_order: 2, variants: [{ id: 'v2', title: 'Default Title', price_minor: 4000, available: 5 }], sessions: [{ session_id: 's1', order_until: until }] });
    const wine = () => shopOffers().items[0];
    const both = async () => {
      offers = shopOffers({ items: [wine(), glass()] });
      await toGoods();
      for (const b of document.querySelectorAll<HTMLElement>(PLUS)) b.click();
      await settle();
      expect(text('.vino-goods-total')).toBe('TotalILS 420');
    };

    it.each([
      ['the only product', false],
      ['one of two products', true],
    ])('back on "Your details": %s closes, the buyer is told and nothing is paid', async (_name, two) => {
      if (two) await both();
      else {
        await toGoods();
        await press(PLUS);
      }
      await press('.vino-modal-back-link:not(.vino-goods-skip)');
      vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2030-11-21T10:00:01Z'));
      await press(PRIMARY);
      expect(starts()).toHaveLength(0);
      expect(text('#vino-modal-title')).toBe('Your details');
      expect(text('.vino-step-errors')).toBe(en.modal.goods.errors.closed);
      await press(PRIMARY);
      if (two) {
        expect(text('.vino-goods-total')).toBe('TotalILS 330');
        await press(PRIMARY);
        expect(starts()[0].body.shop_items).toEqual([{ session_id: 's1', variant_id: 'v2', qty: 1 }]);
      } else expect(starts()[0].body).not.toHaveProperty('shop_items');
    });

    it('checkout.shop_items_closed reads the offers past the cache and drops only the closed product', async () => {
      start = (n) => (n === 1 ? refusal('checkout.shop_items_closed', 422) : ok());
      await both();
      offers = shopOffers({ items: [glass()] });
      await press(PRIMARY);
      const reads = calls.filter((c) => c.url.includes('/events/e1'));
      expect(reads.map((c) => c.cache)).toEqual([undefined, 'no-store']);
      expect(text('.vino-step-errors')).toBe(en.modal.goods.errors.closed);
      await press(PRIMARY);
      expect(starts()[1].body).toMatchObject({ shop_items: [{ variant_id: 'v2', qty: 1 }], expected_total: 33000 });
    });

    it.each([
      ['names no closed product', 200],
      ['fails', 503],
    ])('checkout.shop_items_closed drops all goods when the reload %s', async (_name, status) => {
      start = (n) => (n === 1 ? refusal('checkout.shop_items_closed', 422) : ok());
      await both();
      eventStatus = status;
      await press(PRIMARY);
      expect($('.vino-goods')).toBeNull();
      await press(PRIMARY);
      expect(starts()[1].body).not.toHaveProperty('shop_items');
    });
  });

  it('begin_checkout carries the total of tickets and goods, and the ticket total without goods', async () => {
    const track = vi.spyOn(analytics, 'trackBeginCheckout').mockImplementation(() => {});
    start = (n) => (n === 1 ? json({ checkout_token: 'ct', redirect_url: 'https://pay.test/1', expires_at: 'x', pricing: { total: 29000 }, shop: { ticket_total: 29000, shop_total: 9000, total: 38000, currency: 'ILS' } }, 201) : ok());
    await toGoods();
    await press(PLUS);
    await press(PRIMARY);
    expect(track.mock.calls[0].slice(1)).toEqual([38000, 'ILS']);
    unmount(component!);
    offers = null;
    await toGoods();
    expect(track.mock.calls[1].slice(1)).toEqual([29000, 'ILS']);
  });

  it('Back keeps the goods in the summary and minus removes them', async () => {
    await toGoods();
    await press(PLUS);
    await press('.vino-modal-back-link:not(.vino-goods-skip)');
    expect(text('#vino-modal-title')).toBe('Your details');
    expect(text('.vino-goods-total')).toContain('380');
    await press(PRIMARY);
    await press(MINUS);
    expect($('.vino-goods-total')).toBeNull();
  });
});

it('the goods strings exist in ru, en and he', () => {
  const keys = (o: object): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v).map((x) => `${k}.${x}`) : [k])).sort();
  expect(keys(ru.modal.goods)).toEqual(keys(en.modal.goods));
  expect(keys(he.modal.goods)).toEqual(keys(en.modal.goods));
});
