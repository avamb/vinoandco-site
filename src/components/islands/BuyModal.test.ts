// @vitest-environment jsdom
/**
 * The purchase modal against a mocked platform. Nothing here reaches the
 * network: `checkout/start` on the real API creates real holds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, type Component } from 'svelte';
import BuyModal from './BuyModal.svelte';
import ru from '../../i18n/ru.json';
import en from '../../i18n/en.json';
import he from '../../i18n/he.json';
import { nav } from '../../lib/purchase.ts';
import * as analytics from '../../scripts/analytics.ts';
import type { FeedSession, FeedTier } from '../../arena/types.ts';

function tier(p: Partial<FeedTier> = {}): FeedTier {
  return {
    id: 't1', name: 'Входной билет', pricing_mode: 'fixed', price_amount: 29000, currency: 'ILS', pwyw_min: null, pwyw_max: null,
    capacity: 100, sale_window_start: null, sale_window_end: null, sort_order: 0, current_price: 29000, next_price_change_at: null,
    is_open: true, available: 50, is_addon: false, ...p,
  };
}

function session(tiers: FeedTier[], p: Partial<FeedSession> = {}): FeedSession {
  return {
    id: 's1', start_at: '2030-11-21T18:30:00Z', end_at: '2030-11-21T21:30:00Z', sales_end_at: '2030-11-21T18:30:00Z', doors_open_at: null,
    capacity_total: 100, status: 'scheduled', buyer_fields: [], service_fee_percent: '0', promo_codes_available: true,
    consent: { required: false }, marketing_optin: { enabled: false }, timezone: 'Asia/Jerusalem', sales_state: 'open', tiers,
    poster_media_id: null, poster_url: null, ...p,
  };
}

type Call = { url: string; method: string; headers: Record<string, string>; body: any };
let calls: Call[];
let routes: Record<string, (c: Call) => Response>;
let component: ReturnType<typeof mount> | null;

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  routes = {};
  document.body.innerHTML = '<button data-vino-buy data-session="s1" id="buy">Купить билет</button><div id="root"></div>';
  sessionStorage.clear();
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    const c: Call = { url, method: init.method ?? 'GET', headers: (init.headers ?? {}) as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : null };
    calls.push(c);
    for (const [part, fn] of Object.entries(routes)) if (url.includes(part)) return fn(c);
    if (url.includes('/funnel')) return new Response(null, { status: 204 });
    if (url.includes('/events/e1')) return json({ error: { code: 'feed.fetch_failed', message: '' } }, 503);
    throw new Error(`unexpected ${url}`);
  });
  vi.spyOn(nav, 'go').mockImplementation(() => {});
});

afterEach(() => {
  if (component) unmount(component);
  component = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// The funnel dedupes per event and session for the whole module (one page view), so a test
// that needs fresh beacons uses its own event and session ids.
function open(sessions: FeedSession[], ids: { eventId?: string; sessionId?: string } = {}, t: typeof ru = ru) {
  const eventId = ids.eventId ?? 'e1';
  const sessionId = ids.sessionId ?? 's1';
  document.getElementById('buy')!.dataset.session = sessionId;
  // Astro's .svelte typings describe the Astro wrapper, not the Svelte component.
  component = mount(BuyModal as unknown as Component<Record<string, unknown>>, {
    target: document.getElementById('root')!,
    props: {
      t: t.modal, lang: 'ru', intl: 'ru-RU', eventId, eventName: 'Премьера', eventPath: '/event/premera/', sessions,
      apiBase: 'https://api.test', feedToken: 'tok', returnUrl: 'https://new.vinoandco.events/order-status/', sessionId,
    },
  });
  flushSync();
  document.getElementById('buy')!.click();
  flushSync();
}

const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
  flushSync();
};
function type(sel: string, value: string) {
  const el = $<HTMLInputElement>(sel);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}
function fill() {
  type('#vino-field-fullname', 'Анна Коэн');
  type('#vino-field-phone', '+972501234567');
  type('#vino-field-email', 'anna@example.com');
}
const pay = () => $<HTMLButtonElement>('.vino-modal-btn-primary').click();

describe('BuyModal', () => {
  it('with one category opens on "Your details" with the WordPress texts', async () => {
    open([session([tier()])]);
    await settle();
    expect($('#vino-modal-title').textContent).toBe('Ваши данные');
    expect($('.vino-modal-timer').textContent).toBe('После нажатия «ОПЛАТИТЬ» мы держим места 20 минут');
    expect($('.vino-booking-summary').textContent).toContain('Билет');
    expect($('.vino-booking-summary').textContent).toContain('290');
    expect($('#vino-field-phone').getAttribute('placeholder')).toBe('+972');
    // the funnel counts the click on "Buy ticket", the session and the chosen tickets, without consent
    const beacons = calls.filter((c) => c.url.endsWith('/v1/public/funnel'));
    expect(beacons.map((c) => c.body.step)).toEqual(['tickets_click', 'session_open', 'seats_chosen']);
    expect(beacons.every((c) => c.body.surface === 'external_site')).toBe(true);
    expect(beacons[0].body.session_id).toBeUndefined();
    expect(beacons[1].body.session_id).toBe('s1');
  });

  it.each([
    ['ru', ru, 'После нажатия «ОПЛАТИТЬ» мы держим места 20 минут'],
    ['en', en, 'After you press PAY NOW, we hold your places for 20 minutes'],
    ['he', he, 'לאחר לחיצה על „לתשלום” נשמור את המקומות ל-20 דקות'],
  ])('%s: the timer line promises a hold only after the pay button, named by its label', async (_, strings, text) => {
    open([session([tier()])], {}, strings);
    await settle();
    expect($('.vino-modal-timer').textContent).toBe(text);
    expect(text).toContain(strings.modal.pay);
  });

  it('a click on "Buy ticket" sends tickets_click before the session opens, and only once per page view', async () => {
    open([session([tier()], { id: 's2' })], { eventId: 'e2', sessionId: 's2' });
    await settle();
    // a second press on the same button in the same page view adds no beacon
    $<HTMLElement>('#buy').click();
    flushSync();
    await settle();
    const beacons = calls.filter((c) => c.url.endsWith('/v1/public/funnel'));
    expect(beacons.map((c) => c.body.step)).toEqual(['tickets_click', 'session_open', 'seats_chosen']);
    expect(beacons[0].body).toMatchObject({ event_id: 'e2', surface: 'external_site' });
    expect(beacons[0].body.session_id).toBeUndefined();
    expect(beacons[1].body).toMatchObject({ event_id: 'e2', session_id: 's2' });
  });

  it('with several categories starts with "Select ticket" and hides a sold-out one', async () => {
    open([session([tier({ id: 'a', name: 'VIP', current_price: 50000 }), tier({ id: 'b', name: 'Обычный' }), tier({ id: 'c', name: 'Ранний', available: 0 })])]);
    await settle();
    expect($('#vino-modal-title').textContent).toBe('Выбор билета');
    const options = [...document.querySelectorAll('#vino-modal-category option')].map((o) => o.textContent!.replace(/ /g, ' '));
    expect(options).toEqual(['— выберите —', 'VIP — 500 ILS', 'Обычный — 290 ILS']);
    pay(); // "Далее →" without a choice
    flushSync();
    expect($('.vino-field-error').textContent).toBe('Выберите категорию');
    const select = $<HTMLSelectElement>('#vino-modal-category');
    select.value = 'a';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    pay();
    flushSync();
    expect($('#vino-modal-title').textContent).toBe('Ваши данные');
    expect($('.vino-modal-back-link').textContent).toBe('← Назад');
  });

  it('refuses PAY until name, phone and a valid e-mail are filled', async () => {
    open([session([tier()])]);
    await settle();
    type('#vino-field-email', 'not-an-email');
    pay();
    flushSync();
    expect($('.vino-step-errors').textContent).toBe('Заполните все обязательные поля');
    expect($('.vino-field-error').textContent).toBe('Введите корректный email');
    expect(calls.some((c) => c.url.includes('checkout/start'))).toBe(false);
  });

  it('PAY sends one checkout/start with an Idempotency-Key and goes to the payment page', async () => {
    sessionStorage.setItem('arena_attribution', JSON.stringify({ ref: 'QR7', utm_source: 'ig', landed_at: '2026-11-06T10:00:00Z' }));
    routes['checkout/start'] = () => json({ checkout_token: 'ct-1', redirect_url: 'https://allpay.test/pay/1', expires_at: 'x', pricing: { total: 58000 } }, 201);
    open([session([tier()])]);
    await settle();
    fill();
    $<HTMLButtonElement>('.vino-qty-row .vino-qty-btn:last-child').click();
    flushSync();
    pay();
    await settle();
    const start = calls.find((c) => c.url.endsWith('/v1/public/feeds/tok/checkout/start'))!;
    expect(start.method).toBe('POST');
    expect(start.headers['Idempotency-Key']).toMatch(/.{8,}/);
    expect(start.body).toMatchObject({
      session_id: 's1',
      ga_items: [{ tier_id: 't1', quantity: 2 }],
      buyer: { email: 'anna@example.com', name: 'Анна Коэн', phone: '+972501234567' },
      return_url: 'https://new.vinoandco.events/order-status/',
      locale: 'ru',
      attribution: { ref: 'QR7', utm_source: 'ig' },
      expected_total: 58000,
    });
    expect(nav.go).toHaveBeenCalledWith('https://allpay.test/pay/1');
    expect(sessionStorage.getItem('vc_checkout_token')).toBe('ct-1');
    // No banner answer (notice mode): allowed, notice text version, no GA id, no cookies sent that are not there.
    expect(start.body.buyer_context).toMatchObject({ tracking_consent: true, tracking_consent_text_version: 'notice-2026-11-16' });
    expect(start.body.buyer_context.ga_client_id).toBeUndefined();
    expect(start.body.tracking_consent).toBeUndefined();
  });

  it('PAY carries click ids, marketing cookies and the consent answer in buyer_context', async () => {
    sessionStorage.setItem('arena_click_ids', JSON.stringify({ fbclid: 'FB1', gclid: 'G1' }));
    const consent = { granted: true, version: '2026-11-06', at: '2026-11-07T10:00:00Z' };
    document.cookie = `vc_consent=${encodeURIComponent(JSON.stringify(consent))}; path=/`;
    document.cookie = '_fbp=fb.1.111.222; path=/';
    document.cookie = '_ga=GA1.1.333.444; path=/';
    routes['checkout/start'] = () => json({ checkout_token: 'ct', redirect_url: 'https://allpay.test/p', expires_at: 'x', pricing: { total: 29000 } }, 201);
    open([session([tier()])]);
    await settle();
    fill();
    pay();
    await settle();
    const ctx = calls.find((c) => c.url.includes('checkout/start'))!.body.buyer_context;
    expect(ctx).toMatchObject({ fbclid: 'FB1', gclid: 'G1', fbp: 'fb.1.111.222', ga_client_id: '333.444', tracking_consent: true, tracking_consent_text_version: '2026-11-06' });
    expect(ctx.fbc).toBeUndefined();
    expect(ctx.page_url).toMatch(/^http/);
    for (const c of ['vc_consent', '_fbp', '_ga']) document.cookie = `${c}=; path=/; max-age=0`;
  });

  it('a lost answer keeps the key; another body after a 409 mismatch gets a new one', async () => {
    let n = 0;
    routes['checkout/start'] = () => {
      n++;
      if (n === 1) throw new TypeError('Failed to fetch');
      if (n === 2) return json({ error: { code: 'idempotency.body_mismatch', message: '' } }, 409);
      return json({ checkout_token: 'ct', redirect_url: 'https://allpay.test/p', expires_at: 'x', pricing: { total: 29000 } }, 201);
    };
    open([session([tier()])]);
    await settle();
    fill();
    pay();
    await settle();
    expect($('.vino-step-errors').textContent).toBe('Ошибка. Попробуйте снова.');
    pay();
    await settle();
    expect($('.vino-step-errors').textContent).toBe('Данные заказа изменились. Нажмите «ОПЛАТИТЬ» ещё раз.');
    pay();
    await settle();
    const keys = calls.filter((c) => c.url.includes('checkout/start')).map((c) => c.headers['Idempotency-Key']);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[1]);
    expect(nav.go).toHaveBeenCalledTimes(1);
  });

  it('shows the site words for platform error codes', async () => {
    routes['checkout/start'] = () => json({ error: { code: 'reservation.over_capacity', message: 'x' } }, 409);
    open([session([tier()])]);
    await settle();
    fill();
    pay();
    await settle();
    expect($('.vino-step-errors').textContent).toBe('К сожалению, выбранные билеты уже недоступны. Обновите страницу и попробуйте снова.');
    expect($<HTMLButtonElement>('.vino-modal-btn-primary').disabled).toBe(false);
  });

  it('a changed price is shown and confirmed by the next PAY with a new key', async () => {
    let n = 0;
    routes['checkout/start'] = () =>
      ++n === 1
        ? json({ error: { code: 'checkout.price_changed', message: '', details: { expected_total: 29000, actual_total: 31000, currency: 'ILS' } } }, 409)
        : json({ checkout_token: 'ct', redirect_url: 'https://allpay.test/p', expires_at: 'x', pricing: { total: 31000 } }, 201);
    open([session([tier()])]);
    await settle();
    fill();
    pay();
    await settle();
    expect($('.vino-step-errors').textContent).toContain('310');
    pay();
    await settle();
    const starts = calls.filter((c) => c.url.includes('checkout/start'));
    expect(starts[1].body.expected_total).toBe(31000);
    expect(starts[1].headers['Idempotency-Key']).not.toBe(starts[0].headers['Idempotency-Key']);
  });

  it('applies a promo code through checkout/quote and sends it with PAY', async () => {
    routes['checkout/quote'] = (c) =>
      json({ pricing: { subtotal: 29000, discount: 2900, total: 26100, currency: 'ILS', unit_price: 29000, quantity: 1, platform_fee: 0, provider_fee: 0, tax: 0 }, promo_applied: c.body.promo_code === 'CAT', marketing_discount_applied: false });
    routes['checkout/start'] = () => json({ checkout_token: 'ct', redirect_url: 'https://allpay.test/p', expires_at: 'x', pricing: { total: 26100 } }, 201);
    open([session([tier()])]);
    await settle();
    $<HTMLButtonElement>('.vino-promo-toggle').click();
    flushSync();
    type('.vino-promo-row input', 'CAT');
    $<HTMLButtonElement>('.vino-promo-apply').click();
    await settle();
    expect(calls.find((c) => c.url.includes('checkout/quote'))!.body).toEqual({ session_id: 's1', ga_items: [{ tier_id: 't1', quantity: 1 }], promo_code: 'CAT' });
    expect($('.vino-promo-result').textContent).toBe('✓ Промокод применён');
    expect($('.vino-promo-line').textContent).toContain('Промокод CAT: −29');
    expect($('.vino-booking-summary').textContent).toContain('261');
    fill();
    pay();
    await settle();
    const start = calls.find((c) => c.url.includes('checkout/start'))!;
    expect(start.body.promo_code).toBe('CAT');
    expect(start.body.expected_total).toBe(26100);
  });

  it('a refused promo code shows the dictionary text and does not block PAY', async () => {
    routes['checkout/quote'] = () => json({ error: { code: 'promo.not_found', message: '' } }, 422);
    open([session([tier()])]);
    await settle();
    $<HTMLButtonElement>('.vino-promo-toggle').click();
    flushSync();
    type('.vino-promo-row input', 'NOPE');
    $<HTMLButtonElement>('.vino-promo-apply').click();
    await settle();
    expect($('.vino-promo-result').textContent).toBe('Промокод не найден');
    expect($<HTMLButtonElement>('.vino-promo-apply').disabled).toBe(false);
  });

  it('sends the mailing tick with the text version of the session', async () => {
    routes['checkout/start'] = () => json({ checkout_token: 'ct', redirect_url: 'https://allpay.test/p', expires_at: 'x', pricing: { total: 29000 } }, 201);
    open([session([tier()], { marketing_optin: { enabled: true, org_name: 'Vino&Co', text_version: 'v3', discount: { type: 'percent', value: 10 } } })]);
    await settle();
    expect($('.vino-modal-check').textContent).toContain('Присылайте мне новости и предложения от Vino&Co. Скидка 10 % на этот заказ.');
    $<HTMLInputElement>('.vino-modal-check input').click();
    flushSync();
    fill();
    pay();
    await settle();
    expect(calls.find((c) => c.url.includes('checkout/start'))!.body.marketing_consent).toEqual({ accepted: true, text_version: 'v3' });
  });
});

const PLUS = '.vino-qty-row .vino-qty-btn:last-child';
const MINUS = '.vino-qty-row .vino-qty-btn:first-child';
const click = (sel: string) => {
  $<HTMLElement>(sel).click();
  flushSync();
};

describe('BuyModal: analytics', () => {
  const twoTiers = () => [tier({ id: 'a', name: 'VIP' }), tier({ id: 'b', name: 'Обычный' })];

  it.each<[string, () => void]>([
    ['a quantity', () => click(PLUS)],
    ['typing', () => type('#vino-field-fullname', 'А')],
    ['PAY', () => pay()],
  ])('one category: add_to_cart comes with %s, not with the window, once per opening', async (_n, act) => {
    const add = vi.spyOn(analytics, 'trackAddToCart').mockImplementation(() => {});
    open([session([tier()])]);
    await settle();
    expect(add).not.toHaveBeenCalled();
    act();
    fill();
    click(PLUS);
    pay();
    flushSync();
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0]![0].id).toBe('s1');
    click('.vino-modal-close');
    click('#buy');
    await settle();
    expect(add).toHaveBeenCalledTimes(1);
    click(PLUS);
    expect(add).toHaveBeenCalledTimes(2);
  });

  it('several categories: add_to_cart comes with "Next"', async () => {
    const add = vi.spyOn(analytics, 'trackAddToCart').mockImplementation(() => {});
    open([session(twoTiers())]);
    await settle();
    const select = $<HTMLSelectElement>('#vino-modal-category');
    select.value = 'a';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    expect(add).not.toHaveBeenCalled();
    pay(); // "Next"
    flushSync();
    expect(add).toHaveBeenCalledTimes(1);
    click('.vino-modal-back-link');
    pay();
    flushSync();
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('begin_checkout names the session too', async () => {
    const begin = vi.spyOn(analytics, 'trackBeginCheckout').mockImplementation(() => {});
    routes['checkout/start'] = start201;
    open([session([tier()])]);
    await settle();
    fill();
    pay();
    await settle();
    expect(begin.mock.calls[0]![0].id).toBe('s1');
  });
});

describe('BuyModal: the same attempt after a lost answer', () => {
  const key = (i: number) => starts()[i]!.headers['Idempotency-Key'];
  const lost = () => {
    throw new TypeError('Failed to fetch');
  };
  const restore = () => {
    const e = new Event('pageshow') as Event & { persisted?: boolean };
    e.persisted = true;
    window.dispatchEvent(e);
    flushSync();
  };
  const accepted = () => json({ checkout_token: 'ct-1', redirect_url: 'https://allpay.test/p', expires_at: new Date(Date.now() + 1_800_000).toISOString(), pricing: { total: 29000 } }, 201);
  const status = (s: string) => () => json({ status: s, checkout_token: 'ct-1', checkout_session_id: 'cs', payment_url: 'https://allpay.test/p', event: { event_id: 'e1' }, items: [], tickets: [] });

  it('survives closing the window and a cookie that appeared meanwhile: same key, same body', async () => {
    let n = 0;
    routes['checkout/start'] = () => (++n === 1 ? lost() : accepted());
    open([session([tier()])]);
    await settle();
    fill();
    pay();
    await settle();
    click('.vino-modal-close');
    document.cookie = '_fbp=fb.1.9.9; path=/';
    click('#buy');
    await settle();
    pay();
    await settle();
    document.cookie = '_fbp=; path=/; max-age=0';
    expect(starts()).toHaveLength(2);
    expect(key(1)).toBe(key(0));
    expect(starts()[1]!.body).toEqual(starts()[0]!.body);
    expect(nav.go).toHaveBeenCalledTimes(1);
  });

  it('a throwing ad script does not stop the buyer from reaching the payment page', async () => {
    const begin = vi.spyOn(analytics, 'trackBeginCheckout').mockImplementation(() => {
      throw new Error('fbq is broken');
    });
    routes['checkout/start'] = accepted;
    open([session([tier()])]);
    await settle();
    fill();
    pay();
    await settle();
    begin.mockRestore();
    expect(nav.go).toHaveBeenCalledWith('https://allpay.test/p');
    expect(starts()).toHaveLength(1);
  });

  /** The status could not be read when the page came back: PAY has to ask for it itself. */
  async function payAndComeBack(answer: () => Response) {
    let reads = 0;
    routes['checkout/start'] = accepted;
    routes['checkout/ct-1'] = () => (++reads === 1 ? lost() : answer());
    open([session([tier()])]);
    await settle();
    fill();
    pay();
    await settle();
    restore();
    await settle();
    expect(document.querySelector('.vino-unpaid')).toBeNull();
    pay();
    await settle();
  }

  it('back from the payment page, the order still unpaid: the same checkout again', async () => {
    await payAndComeBack(status('pending'));
    expect(starts()).toHaveLength(2);
    expect(key(1)).toBe(key(0));
    expect(nav.go).toHaveBeenCalledTimes(2);
  });

  it.each(['cancelled', 'expired'])('back from the payment page, the order %s: a new order', async (s) => {
    await payAndComeBack(status(s));
    expect(starts()).toHaveLength(2);
    expect(key(1)).not.toBe(key(0));
  });

  it('back from the payment page, the order paid: no second order, the notice leads to it', async () => {
    await payAndComeBack(status('paid'));
    expect(starts()).toHaveLength(1);
    expect($('.vino-unpaid').textContent).toContain('Этот заказ уже оплачен.');
    expect(primary().disabled).toBe(false);
  });

  it('back from the payment page, the status unknown: nothing is sent', async () => {
    await payAndComeBack(lost);
    expect(starts()).toHaveLength(1);
    expect($('.vino-step-errors').textContent).toBe('Ошибка. Попробуйте снова.');
    expect(primary().disabled).toBe(false);
  });

  it('PAY pressed after the 3 s, the read still open: busy, nothing sent until the status is known', async () => {
    const first = later();
    const second = later();
    let reads = 0;
    routes['checkout/start'] = accepted;
    routes['checkout/ct-1'] = () => (++reads === 1 ? first.answer() : second.answer());
    open([session([tier()])]);
    await settle();
    fill();
    pay();
    await settle();
    restore();
    expect(primary().textContent).toBe('Обработка...');
    await new Promise((r) => setTimeout(r, 3_100));
    flushSync();
    pay();
    await settle();
    expect(starts()).toHaveLength(1);
    expect(primary().disabled).toBe(true);
    second.give(status('paid')());
    await settle();
    first.give(status('pending')()); // the older answer comes last and changes nothing
    await settle();
    expect(starts()).toHaveLength(1);
    expect($('.vino-unpaid').textContent).toContain('Этот заказ уже оплачен.');
  });

  it('an order cancelled in the window is not sent again', async () => {
    routes['checkout/start'] = accepted;
    routes['checkout/ct-1/cancel'] = () => json({ status: 'cancelled', cancelled: true });
    routes['checkout/ct-1'] = status('pending');
    open([session([tier()])]);
    await settle();
    fill();
    pay();
    await settle();
    restore();
    click('.vino-modal-close');
    click('#buy');
    await settle();
    $<HTMLButtonElement>('.vino-unpaid button').click();
    await settle();
    pay();
    await settle();
    expect(starts()).toHaveLength(2);
    expect(key(1)).not.toBe(key(0));
  });
});

describe('BuyModal: promo code and quantity', () => {
  const quoted = (total: number, discount: number) => json({ pricing: { subtotal: total + discount, discount, total, currency: 'ILS', unit_price: 29000, quantity: 1, platform_fee: 0, provider_fee: 0, tax: 0 }, promo_applied: true, marketing_discount_applied: false });
  const summary = () => $('.vino-booking-summary').textContent!;
  const requote = () => new Promise((r) => setTimeout(r, 280)).then(settle);
  async function withPromo() {
    routes['checkout/quote'] = () => quoted(26100, 2900);
    routes['checkout/start'] = start201;
    open([session([tier()])]);
    await settle();
    fill();
    click('.vino-promo-toggle');
    type('.vino-promo-row input', 'CAT');
    click('.vino-promo-apply');
    await settle();
    expect(summary()).toContain('261');
  }

  it('shows no old total and does not sell until the new price comes', async () => {
    await withPromo();
    const next = later();
    routes['checkout/quote'] = next.answer;
    click(PLUS);
    const check = () => {
      expect(summary()).not.toContain('261');
      expect(summary()).toContain('Пересчитываем...');
      expect(primary().disabled).toBe(true);
      expect(primary().textContent).toBe('Пересчитываем...');
    };
    check();
    await requote();
    check();
    next.give(quoted(52200, 5800));
    await settle();
    expect(summary()).toContain('522');
    expect(primary().disabled).toBe(false);
    pay();
    await settle();
    expect(starts()[0]!.body).toMatchObject({ ga_items: [{ tier_id: 't1', quantity: 2 }], promo_code: 'CAT', expected_total: 52200 });
  });

  it('ignores the answer for an older quantity', async () => {
    await withPromo();
    const two = later();
    const three = later();
    routes['checkout/quote'] = (c) => (c.body.ga_items[0].quantity === 2 ? two.answer() : three.answer());
    click(PLUS);
    await requote();
    click(PLUS);
    await requote();
    two.give(quoted(52200, 5800));
    await settle();
    expect(summary()).not.toContain('522');
    expect(primary().disabled).toBe(true);
    three.give(quoted(78300, 8700));
    await settle();
    expect(summary()).toContain('783');
    // and an older answer that comes last does not win either
    expect(primary().disabled).toBe(false);
  });

  it('a quantity changed while the code is checked for the first time asks again for the new one', async () => {
    const one = later();
    routes['checkout/quote'] = (c) => (c.body.ga_items[0].quantity === 1 ? one.answer() : quoted(52200, 5800));
    open([session([tier()])]);
    await settle();
    click('.vino-promo-toggle');
    type('.vino-promo-row input', 'CAT');
    click('.vino-promo-apply');
    click(PLUS);
    one.give(quoted(26100, 2900));
    await requote();
    expect(summary()).toContain('522');
  });

  it('back at the first quantity keeps the price on hand', async () => {
    await withPromo();
    click(PLUS);
    click(MINUS);
    expect(summary()).toContain('261');
    expect(primary().disabled).toBe(false);
  });

  it('a failed recalculation removes the code, says so and sells at the full price', async () => {
    await withPromo();
    routes['checkout/quote'] = () => {
      throw new TypeError('Failed to fetch');
    };
    click('.vino-promo-toggle'); // the box is folded: it opens for the message
    click(PLUS);
    await requote();
    expect($('.vino-promo-result').textContent).toBe('Промокод убран. Ошибка. Попробуйте снова.');
    expect(summary()).toContain('580');
    expect(primary().disabled).toBe(false);
    pay();
    await settle();
    expect(starts()[0]!.body.promo_code).toBeUndefined();
    expect(starts()[0]!.body.expected_total).toBe(58000);
  });
});

/** An answer the test gives when it wants to. */
function later() {
  let give!: (r: Response) => void;
  const promise = new Promise<Response>((r) => (give = r));
  return { give, answer: () => promise as unknown as Response };
}
const start201 = () => json({ checkout_token: 'ct-new', redirect_url: 'https://allpay.test/p', expires_at: 'x', pricing: { total: 29000 } }, 201);
const starts = () => calls.filter((c) => c.url.includes('checkout/start'));
const primary = () => $<HTMLButtonElement>('.vino-modal-btn-primary');
const event = (tiers: FeedTier[], p: Partial<FeedSession> = {}) => json({ event: { id: 'e1', sessions: [session(tiers, p)] } });

describe('BuyModal: tickets that went off sale while the buyer types', () => {
  const vip = tier({ id: 'a', name: 'VIP', current_price: 50000 });
  const basic = tier({ id: 'b', name: 'Обычный' });
  const GONE = 'Выбранной категории билетов больше нет в продаже. Выберите другую.';
  const NONE = 'К сожалению, билеты больше недоступны.';

  it('sold out: says so, PAY is off, the typed details stay', async () => {
    const live = later();
    routes['/events/e1'] = live.answer;
    open([session([tier()])]);
    fill();
    live.give(event([tier({ available: 0 })]));
    await settle();
    expect($('.vino-step-errors').textContent).toBe(NONE);
    expect(primary().disabled).toBe(true);
    expect($<HTMLInputElement>('#vino-field-fullname').value).toBe('Анна Коэн');
    pay();
    await settle();
    expect(starts()).toHaveLength(0);
  });

  it('sold out on the selection step: says so and "Next" is off', async () => {
    routes['/events/e1'] = () => event([{ ...vip, available: 0 }, { ...basic, is_open: false }]);
    open([session([vip, basic])]);
    await settle();
    expect($('#vino-modal-title').textContent).toBe('Выбор билета');
    expect($('.vino-step-errors').textContent).toBe(NONE);
    expect(primary().disabled).toBe(true);
  });

  it('a session that left the feed is not replaced by another date', async () => {
    routes['/events/e1'] = () => event([tier()], { id: 's-other' });
    open([session([tier()])]);
    await settle();
    expect($('.vino-step-errors').textContent).toBe(NONE);
    expect(primary().disabled).toBe(true);
  });

  it('reopening with a date that is gone does not put another date in its place', async () => {
    routes['/events/e1'] = () => event([tier()], { id: 's-other' });
    open([session([tier()])]);
    await settle();
    $<HTMLButtonElement>('.vino-modal-close').click();
    flushSync();
    routes['/events/e1'] = () => json({}, 503);
    $('#buy').click();
    await settle();
    fill();
    expect($('.vino-step-errors').textContent).toBe(NONE);
    expect(primary().disabled).toBe(true);
    pay();
    await settle();
    expect(starts()).toHaveLength(0);
  });

  it('replaced category: back to the choice with a message, nothing chosen for the buyer, details kept', async () => {
    const live = later();
    routes['/events/e1'] = live.answer;
    routes['checkout/start'] = start201;
    open([session([vip])]);
    fill();
    live.give(event([{ ...vip, available: 0 }, basic]));
    await settle();
    expect($('#vino-modal-title').textContent).toBe('Выбор билета');
    expect($('.vino-step-errors').textContent).toBe(GONE);
    const select = $<HTMLSelectElement>('#vino-modal-category');
    expect(select.value).toBe('');
    select.value = 'b';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    pay(); // "Next"
    flushSync();
    expect($<HTMLInputElement>('#vino-field-email').value).toBe('anna@example.com');
    expect($<HTMLInputElement>('#vino-field-phone').value).toBe('+972501234567');
    pay();
    await settle();
    expect(starts()[0].body).toMatchObject({ ga_items: [{ tier_id: 'b', quantity: 1 }], expected_total: 29000 });
  });

  it('fresh data during a payment does not disturb it; after a refusal it is applied', async () => {
    const live = later();
    const started = later();
    routes['/events/e1'] = live.answer;
    routes['checkout/start'] = started.answer;
    open([session([vip])]);
    fill();
    pay();
    await settle();
    live.give(event([{ ...vip, available: 0 }, basic]));
    await settle();
    expect($('#vino-modal-title').textContent).toBe('Ваши данные');
    expect(primary().textContent).toBe('Обработка...');
    started.give(json({ error: { code: 'reservation.over_capacity', message: '' } }, 409));
    await settle();
    expect($('#vino-modal-title').textContent).toBe('Выбор билета');
    expect($('.vino-step-errors').textContent).toBe(GONE);
  });

  it('two presses of PAY in one go create one order', async () => {
    routes['checkout/start'] = start201;
    open([session([tier()])]);
    await settle();
    fill();
    const b = primary();
    b.click();
    b.click();
    await settle();
    expect(starts()).toHaveLength(1);
  });
});

describe('BuyModal: an unpaid order of the same event', () => {
  const PAY_URL = 'https://allpay.test/p/old';
  const order = (p: Record<string, unknown> = {}) => json({ status: 'pending', checkout_token: 'ct-old', checkout_session_id: 'cs', payment_url: PAY_URL, event: { event_id: 'e1', session_id: 's1', name: 'Премьера', start_at: '2030-11-21T18:30:00Z' }, items: [], tickets: [], ...p });
  const notice = () => document.querySelector<HTMLElement>('.vino-unpaid');
  const cancel = async () => {
    notice()!.querySelector('button')!.click();
    await settle();
  };
  beforeEach(() => {
    sessionStorage.setItem('vc_checkout_token', 'ct-old');
    sessionStorage.setItem('vc_last_event', JSON.stringify({ path: '/event/premera/', name: 'Премьера' }));
    routes['checkout/ct-old/cancel'] = () => json({ status: 'cancelled', cancelled: true });
    routes['checkout/ct-old'] = () => order();
  });

  it('offers to continue the payment above a form that already works', async () => {
    const status = later();
    routes['checkout/ct-old'] = status.answer;
    open([session([tier()])]);
    await settle();
    expect(notice()).toBeNull();
    fill();
    status.give(order());
    await settle();
    expect(notice()!.textContent).toContain('У вас есть неоплаченный заказ на это мероприятие.');
    expect(notice()!.querySelector('a')!.href).toBe(PAY_URL);
    expect($<HTMLInputElement>('#vino-field-fullname').value).toBe('Анна Коэн');
    expect(primary().disabled).toBe(false);
  });

  it.each([
    ['another event', () => { routes['checkout/ct-old'] = () => order({ event: { event_id: 'e-other' } }); }],
    ['an answer without the event', () => { routes['checkout/ct-old'] = () => order({ event: null }); }],
    ['a paid order', () => { routes['checkout/ct-old'] = () => order({ status: 'paid' }); }],
    ['no payment address', () => { routes['checkout/ct-old'] = () => order({ payment_url: null }); }],
    ['an unsafe payment address', () => { routes['checkout/ct-old'] = () => order({ payment_url: 'javascript:alert(1)' }); }],
    ['a failed read', () => { routes['checkout/ct-old'] = () => { throw new TypeError('Failed to fetch'); }; }],
  ])('no notice: %s', async (_n, arrange) => {
    arrange();
    open([session([tier()])]);
    await settle();
    expect(notice()).toBeNull();
    expect(sessionStorage.getItem('vc_checkout_token')).toBe('ct-old');
  });

  it('finds the order made on the page of another language', async () => {
    sessionStorage.setItem('vc_last_event', JSON.stringify({ path: '/en/event/premera/', name: 'Premiere' }));
    open([session([tier()])]);
    await settle();
    expect(notice()!.querySelector('a')!.href).toBe(PAY_URL);
  });

  it('the pay link is not clickable while the order is being cancelled', async () => {
    const slow = later();
    routes['checkout/ct-old/cancel'] = slow.answer;
    open([session([tier()])]);
    await settle();
    await cancel();
    expect(notice()!.querySelector('a')!.hasAttribute('href')).toBe(false);
    slow.give(json({ error: { code: 'checkout.payment_in_progress', message: '' } }, 409));
    await settle();
    expect(notice()!.querySelector('a')!.href).toBe(PAY_URL);
  });

  describe('browser "Back" from the payment page', () => {
    /** PAY creates `ct-old`, the browser leaves and restores the page with the dialog open. */
    async function payAndReturn(status: () => Response) {
      sessionStorage.clear();
      routes['checkout/start'] = () => json({ checkout_token: 'ct-old', redirect_url: PAY_URL, expires_at: new Date(Date.now() + 1_800_000).toISOString(), pricing: { total: 29000 } }, 201);
      routes['checkout/ct-old'] = status;
      open([session([tier()])]);
      await settle();
      fill();
      pay();
      await settle();
      const e = new Event('pageshow');
      Object.defineProperty(e, 'persisted', { value: true });
      window.dispatchEvent(e);
      flushSync();
    }
    const keyOf = (i: number) => starts()[i].headers['Idempotency-Key'];

    it.each([
      ['cancelled', 'Прошлый заказ закрыт без оплаты. Можно оформить новый.', null],
      ['expired', 'Прошлый заказ закрыт без оплаты. Можно оформить новый.', null],
      ['paid', 'Этот заказ уже оплачен.', 'https://new.vinoandco.events/order-status/'],
    ])('%s: says so, and the next PAY is a new attempt', async (status, words, href) => {
      await payAndReturn(() => order({ status }));
      expect(primary().disabled).toBe(true);
      await settle();
      expect(notice()!.textContent).toContain(words);
      expect(notice()!.querySelector('a')?.href ?? null).toBe(href);
      expect(primary().disabled).toBe(false);
      pay();
      await settle();
      expect(keyOf(1)).not.toBe(keyOf(0));
    });

    it('still payable: offers the payment, PAY keeps its key; after a cancel the key is new', async () => {
      await payAndReturn(() => order());
      await settle();
      expect(notice()!.querySelector('a')!.href).toBe(PAY_URL);
      pay();
      await settle();
      expect(keyOf(1)).toBe(keyOf(0));
      const e = new Event('pageshow');
      Object.defineProperty(e, 'persisted', { value: true });
      window.dispatchEvent(e);
      await settle();
      await cancel();
      pay();
      await settle();
      expect(keyOf(2)).not.toBe(keyOf(0));
    });

    it('PAY waits for the answer 3 s at most', async () => {
      const slow = later();
      await payAndReturn(slow.answer);
      expect(primary().disabled).toBe(true);
      await new Promise((r) => setTimeout(r, 2_500));
      flushSync();
      expect(primary().disabled).toBe(true);
      await new Promise((r) => setTimeout(r, 700));
      flushSync();
      expect(primary().disabled).toBe(false);
      slow.give(order());
      await settle();
      expect(notice()!.querySelector('a')!.href).toBe(PAY_URL);
    });
  });

  it('an answer that comes after close is not shown in the next opening', async () => {
    const first = later();
    let n = 0;
    routes['checkout/ct-old'] = () => (++n === 1 ? first.answer() : order({ status: 'paid' }));
    open([session([tier()])]);
    $<HTMLButtonElement>('.vino-modal-close').click();
    flushSync();
    $('#buy').click();
    flushSync();
    first.give(order());
    await settle();
    expect(n).toBe(2);
    expect(notice()).toBeNull();
  });

  it('cancel removes the notice, forgets the token and reads the places again', async () => {
    let n = 0;
    routes['/events/e1'] = () => event([tier({ available: ++n === 1 ? 0 : 1 })]);
    open([session([tier()])]);
    await settle();
    expect(primary().disabled).toBe(true); // the unpaid order holds the last place
    await cancel();
    expect(calls.find((c) => c.url.endsWith('/v1/public/checkout/ct-old/cancel'))).toMatchObject({ method: 'POST', body: {} });
    expect(notice()).toBeNull();
    expect(sessionStorage.getItem('vc_checkout_token')).toBeNull();
    expect(n).toBe(2);
    expect(primary().disabled).toBe(false);
    expect(document.querySelector('.vino-step-errors')).toBeNull();
  });

  it('a cancel answered "paid" leads to the order instead of a second payment', async () => {
    routes['checkout/ct-old/cancel'] = () => json({ status: 'paid', cancelled: false });
    open([session([tier()])]);
    await settle();
    await cancel();
    expect(notice()!.textContent).toContain('Этот заказ уже оплачен.');
    expect(notice()!.querySelector('a')!.href).toBe('https://new.vinoandco.events/order-status/');
    expect(notice()!.querySelector('button')).toBeNull();
    expect(sessionStorage.getItem('vc_checkout_token')).toBe('ct-old');
  });

  it.each([
    ['409 checkout.payment_in_progress', () => json({ error: { code: 'checkout.payment_in_progress', message: '' } }, 409), 'Оплата ещё обрабатывается. Проверьте статус через минуту.'],
    ['a network error', () => { throw new TypeError('Failed to fetch'); }, 'Не удалось отменить заказ. Попробуйте ещё раз.'],
  ])('a cancel refused by %s keeps the notice and the token', async (_n, answer, message) => {
    routes['checkout/ct-old/cancel'] = answer as () => Response;
    open([session([tier()])]);
    await settle();
    await cancel();
    expect(notice()!.querySelector('[role="alert"]')!.textContent).toBe(message);
    expect(notice()!.querySelector('a')!.href).toBe(PAY_URL);
    expect(sessionStorage.getItem('vc_checkout_token')).toBe('ct-old');
    expect(primary().disabled).toBe(false);
  });
});
