// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, type Component } from 'svelte';
import OrderStatus from './OrderStatus.svelte';
import ru from '../../i18n/ru.json';
import en from '../../i18n/en.json';
import he from '../../i18n/he.json';
import { nextPollDelay, nextUnpaidPollDelay, takeToken, viewOf } from '../../lib/order-status.ts';

type Call = { url: string; method: string };
let calls: Call[];
let statuses: unknown[];
let routes: Record<string, () => Response>;
let component: ReturnType<typeof mount> | null = null;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date('2026-11-06T12:00:00Z'));
  calls = [];
  statuses = [];
  routes = {};
  sessionStorage.clear();
  document.body.innerHTML = '<div id="root"></div>';
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, method: init.method ?? 'GET' });
    for (const [part, fn] of Object.entries(routes)) if (url.includes(part)) return fn();
    if (/\/v1\/public\/checkout\/[^/]+$/.test(url)) return json(statuses.length > 1 ? statuses.shift() : statuses[0]);
    if (url.endsWith('/referral')) return json({ error: { code: 'referral.not_available', message: '' } }, 404);
    throw new Error(`unexpected ${url}`);
  });
});

afterEach(() => {
  if (component) unmount(component);
  component = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function start(query = '', eventPathPattern = '/event/{slug}/') {
  history.replaceState(null, '', `/order-status/${query}`);
  component = mount(OrderStatus as unknown as Component<Record<string, unknown>>, {
    target: document.getElementById('root')!,
    props: {
      t: ru.orderStatus, apiBase: 'https://api.test', feedToken: 'tok', myTicketsPath: '/my-tickets/', upcomingPath: '/upcoming-events/', eventPathPattern,
      shareUrl: 'https://vinoandco.events/upcoming-events/', contactEmail: 'info@vinoandco.events',
    },
  });
  flushSync();
}
const settle = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  flushSync();
};
const text = () => document.getElementById('root')!.textContent!.replace(/\s+/g, ' ');
const pending = { status: 'pending', checkout_token: 'ct', checkout_session_id: 'cs', items: [], tickets: [] };

describe('order status rules', () => {
  it('polls every 2 s for 20 s, then every 5 s up to 2 minutes', () => {
    expect([0, 19_999, 20_000, 119_999, 120_000].map(nextPollDelay)).toEqual([2000, 2000, 5000, 5000, null]);
  });
  it('takes the token from the address once and later from the tab', () => {
    const m = new Map<string, string>();
    const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    expect(takeToken('https://x/order-status/?checkout_token=abc&x=1#h', s)).toEqual({ token: 'abc', cleanUrl: '/order-status/?x=1#h' });
    expect(takeToken('https://x/order-status/', s)).toEqual({ token: 'abc', cleanUrl: null });
  });
  it('a new token in the address drops the event remembered for another order; the same token keeps it', () => {
    sessionStorage.setItem('vc_checkout_token', 'old');
    sessionStorage.setItem('vc_last_event', '{}');
    takeToken('https://x/order-status/?checkout_token=old', sessionStorage);
    expect(sessionStorage.getItem('vc_last_event')).toBe('{}');
    takeToken('https://x/order-status/?checkout_token=new', sessionStorage);
    expect(sessionStorage.getItem('vc_last_event')).toBeNull();
  });
  it('maps platform states to screens', () => {
    expect(['pending', 'paid', 'failed', 'expired', 'cancelled', 'refunded', 'manual_review', 'needs_help', 'weird'].map(viewOf)).toEqual(['pending', 'paid', 'failed', 'expired', 'cancelled', 'refunded', 'review', 'review', 'pending']);
  });
});

describe('OrderStatus', () => {
  it('without a token tells where the status will appear', async () => {
    start();
    await settle();
    expect(text()).toContain('Здесь появится статус вашего заказа после оплаты.');
    expect(calls).toHaveLength(0);
  });

  it('removes the token from the address, checks until paid and shows the WordPress thank-you texts', async () => {
    statuses = [
      pending,
      pending,
      { ...pending, status: 'paid', order_number: 1000123, tickets: [{ ticket_id: 'tk1', human_code: 'AB12', pdf_url: '/v1/public/checkout/ct/tickets/tk1/pdf' }] },
    ];
    start('?checkout_token=ct');
    expect(location.search).toBe('');
    expect(sessionStorage.getItem('vc_checkout_token')).toBe('ct');
    await settle();
    expect(text()).toContain('Проверяем оплату…');
    await settle(2000);
    await settle(2000);
    expect(text()).toContain('Оплата прошла успешно');
    expect(text()).toContain('Ваши билеты успешно отправлены на ваш электронный адрес.');
    expect(text()).toContain('1000123');
    const pdf = document.querySelector<HTMLAnchorElement>('.vc-order__tickets a')!;
    expect(pdf.href).toBe('https://api.test/v1/public/checkout/ct/tickets/tk1/pdf');
    expect(document.querySelectorAll('.vc-order__share a')).toHaveLength(7);
    expect(document.querySelector('.vc-order__referral')).toBeNull();
    const n = calls.length;
    await settle(10_000);
    expect(calls.length).toBe(n); // final state: no more polling
  });

  it('after 2 minutes of pending says the tickets come once the payment is confirmed, and stops', async () => {
    statuses = [pending];
    sessionStorage.setItem('vc_checkout_token', 'ct');
    start();
    await settle();
    await settle(125_000);
    expect(text()).toContain('Когда она подтвердится, билеты придут на e-mail');
    const polls = calls.filter((c) => c.url.endsWith('/checkout/ct')).length;
    expect(polls).toBe(1 + 10 + 20); // t=0, every 2 s to 20 s, every 5 s to 120 s
    await settle(60_000);
    expect(calls.filter((c) => c.url.endsWith('/checkout/ct')).length).toBe(polls);
  });

  it('a failed payment offers to try again on the same payment page', async () => {
    statuses = [{ ...pending, status: 'failed', payment_url: 'https://allpay.test/p/1' }];
    start('?checkout_token=ct');
    await settle();
    expect(text()).toContain('Оплата не прошла');
    expect(document.querySelector<HTMLAnchorElement>('a.vc-btn')!.href).toBe('https://allpay.test/p/1');
  });

  it('an expired order leads back to its event, or to the events list, without /recover', async () => {
    statuses = [{ ...pending, status: 'expired' }];
    start('?checkout_token=ct');
    await settle();
    expect(text()).toContain('Время на оплату истекло');
    expect(document.querySelector('.vc-order button')).toBeNull();
    let link = document.querySelector<HTMLAnchorElement>('.vc-order a.vc-btn--primary')!;
    expect([link.textContent, link.getAttribute('href')]).toEqual(['Выбрать билеты снова', '/upcoming-events/']);
    unmount(component!);
    sessionStorage.setItem('vc_last_event', JSON.stringify({ path: '/event/premera/', name: 'Премьера' }));
    start();
    await settle();
    link = document.querySelector<HTMLAnchorElement>('.vc-order a.vc-btn--primary')!;
    expect([link.textContent, link.getAttribute('href')]).toEqual(['Выбрать билеты снова', '/event/premera/']);
    expect(calls.some((c) => c.url.includes('/recover'))).toBe(false);
  });

  it('shows "Refer a friend" only when the programme answers', async () => {
    statuses = [{ ...pending, status: 'paid' }];
    routes['/referral'] = () => json({ code: 'ANNA10', friend_discount_pct: 10, cashback_pct: 5, share_url: 'https://vinoandco.events/?ref=ANNA10' });
    start('?checkout_token=ct');
    await settle();
    await settle();
    expect(document.querySelector('.vc-order__referral')!.textContent).toContain('ANNA10');
    expect(text()).toContain('скидку 10%');
  });

  const event = { event_id: 'e1', session_id: 's1', name: 'Премьера вина', slug: 'premera', start_at: '2026-11-21T17:30:00Z', venue_name: 'Винотека', timezone: 'Asia/Jerusalem' };

  it('needs_help says the payment is being checked and the organizer will write, and stops polling', async () => {
    statuses = [{ ...pending, status: 'needs_help', event }];
    start('?checkout_token=ct');
    await settle();
    expect(text()).toContain('Мы проверяем ваш платёж');
    expect(text()).toContain('организатор свяжется с вами по e-mail');
    expect(text()).toContain('info@vinoandco.events');
    const n = calls.length;
    await settle(10_000);
    expect(calls.length).toBe(n);
  });

  it('refunded and cancelled orders have their own screens with the event', async () => {
    statuses = [{ ...pending, status: 'refunded', event }];
    start('?checkout_token=ct');
    await settle();
    expect(text()).toContain('Заказ возвращён');
    expect(text()).toContain('Премьера вина');
    unmount(component!);
    component = null;
    statuses = [{ ...pending, status: 'cancelled', event }];
    start('?checkout_token=ct');
    await settle();
    expect(text()).toContain('Заказ отменён');
  });

  it('renders the event block with the date in the venue time zone and uses pdf_url as given', async () => {
    statuses = [{ ...pending, status: 'paid', event, tickets: [{ ticket_id: 'tk1', human_code: 'AB12', pdf_url: 'https://api.test/v1/public/checkout/ct/tickets/tk1/pdf' }] }];
    start('?checkout_token=ct');
    await settle();
    const block = document.querySelector('.vc-order__event')!.textContent!.replace(/\s+/g, ' ');
    expect(block).toContain('Премьера вина');
    // 17:30 UTC is 19:30 in Jerusalem (winter time)
    expect(block).toContain('19:30');
    expect(block).toContain('Винотека');
    expect(document.querySelector<HTMLAnchorElement>('.vc-order__tickets a')!.href).toBe('https://api.test/v1/public/checkout/ct/tickets/tk1/pdf');
  });
});

describe('an order that is not paid yet', () => {
  const PAY_URL = 'https://allpay.test/p/1';
  const unpaid = { ...pending, payment_url: PAY_URL, event: { event_id: 'e1', session_id: 's1', name: 'Премьера', start_at: '2026-11-21T17:30:00Z', timezone: 'Asia/Jerusalem' } };
  const paid = { ...unpaid, status: 'paid', payment_url: null, tickets: [{ ticket_id: 'tk1', human_code: 'AB12', pdf_url: '/pdf' }] };
  const payLink = () => document.querySelector<HTMLAnchorElement>(`#root a[href="${PAY_URL}"]`);
  const reads = () => calls.filter((c) => c.url.endsWith('/checkout/ct')).length;
  /** The pay screen at once: the token is already in the tab. */
  async function reload() {
    sessionStorage.setItem('vc_checkout_token', 'ct');
    start();
    await settle();
    expect(payLink()).not.toBeNull();
  }
  async function cancel() {
    document.querySelector<HTMLButtonElement>('.vc-order button')!.click();
    await settle();
  }

  it('checks at 8 s sharp, then as usual, then every 10 s up to 45 minutes', () => {
    expect([0, 7_000, 8_000, 20_000, 119_999, 120_000, 2_699_999, 2_700_000].map((x) => nextUnpaidPollDelay(x))).toEqual([2000, 1000, 2000, 5000, 5000, 10_000, 10_000, null]);
  });

  it('paid within 8 s of the return never shows the pay link', async () => {
    statuses = [unpaid, unpaid, unpaid, unpaid, paid];
    start('?checkout_token=ct');
    for (let ms = 0; ms < 8000; ms += 500) {
      await settle(ms ? 500 : 0);
      expect(payLink()).toBeNull();
      expect(text()).toContain('Проверяем оплату…');
    }
    await settle(500);
    expect(payLink()).toBeNull();
    expect(text()).toContain('Оплата прошла успешно');
  });

  it('after 8 s offers to pay or cancel, promises no tickets, and still turns into "paid"', async () => {
    statuses = [unpaid];
    start('?checkout_token=ct');
    await settle();
    await settle(7900);
    expect(payLink()).toBeNull();
    await settle(100);
    expect(payLink()!.textContent).toBe('Перейти к оплате');
    expect(text()).toContain('Заказ ещё не оплачен');
    expect(text()).toContain('Премьера');
    expect(text()).toContain('Если вы уже оплатили, подождите минуту: страница обновится сама.');
    expect(document.querySelector('.vc-order button')!.textContent).toBe('Отменить заказ');
    await settle(10 * 60_000); // long past the usual two minutes
    expect(text()).not.toMatch(/билет/i);
    statuses = [paid];
    await settle(10_000);
    expect(payLink()).toBeNull();
    expect(text()).toContain('Оплата прошла успешно');
    expect(document.querySelectorAll('.vc-order__tickets li')).toHaveLength(1);
  });

  it('a token from the tab offers payment at once; the checks stop after 45 minutes', async () => {
    statuses = [unpaid];
    await reload();
    await settle(46 * 60_000);
    const n = reads();
    await settle(5 * 60_000);
    expect(reads()).toBe(n);
    expect(payLink()).not.toBeNull();
    expect(text()).not.toContain('обновится сама');
  });

  it('a payment address that is not http(s) is never a link', async () => {
    statuses = [{ ...unpaid, payment_url: 'javascript:alert(1)' }];
    sessionStorage.setItem('vc_checkout_token', 'ct');
    start();
    await settle();
    expect(document.querySelector('#root a')).toBeNull();
    expect(text()).toContain('Проверяем оплату…');
  });

  it('"Cancel the order" closes it, stops the checks and keeps the token for a reload', async () => {
    statuses = [unpaid];
    await reload();
    routes['/checkout/ct/cancel'] = () => json({ status: 'cancelled', cancelled: true });
    await cancel();
    expect(calls.at(-1)).toMatchObject({ url: 'https://api.test/v1/public/checkout/ct/cancel', method: 'POST' });
    expect(text()).toContain('Заказ отменён');
    expect(payLink()).toBeNull();
    const n = reads();
    await settle(60_000);
    expect(reads()).toBe(n);
    expect(sessionStorage.getItem('vc_checkout_token')).toBe('ct');
  });

  it('a cancel answered "paid" shows the paid screen and reads the tickets, even when the read lags behind', async () => {
    statuses = [unpaid];
    await reload();
    routes['/checkout/ct/cancel'] = () => json({ status: 'paid', cancelled: false });
    await cancel();
    expect(text()).toContain('Оплата прошла успешно');
    expect(payLink()).toBeNull();
    statuses = [paid];
    await settle(2000);
    expect(document.querySelectorAll('.vc-order__tickets li')).toHaveLength(1);
  });

  it('a status read sent before the cancel does not bring the order back', async () => {
    statuses = [unpaid];
    await reload();
    let answer!: (r: Response) => void;
    const plain = globalThis.fetch;
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => (String(input).endsWith('/checkout/ct') ? new Promise<Response>((r) => (answer = r)) : plain(input, init)));
    await settle(2000);
    routes['/checkout/ct/cancel'] = () => json({ status: 'cancelled', cancelled: true });
    await cancel();
    answer(json(unpaid));
    await settle();
    expect(text()).toContain('Заказ отменён');
  });

  it.each([
    ['409 checkout.payment_in_progress', () => json({ error: { code: 'checkout.payment_in_progress', message: '' } }, 409), 'Оплата ещё обрабатывается. Проверьте статус через минуту.'],
    ['a network error', () => { throw new TypeError('Failed to fetch'); }, 'Не удалось отменить заказ. Попробуйте ещё раз.'],
  ])('a cancel refused by %s keeps the order, the token and the checks', async (_n, answer, message) => {
    statuses = [unpaid];
    await reload();
    routes['/checkout/ct/cancel'] = answer as () => Response;
    await cancel();
    expect(document.querySelector('.vc-order__error')!.textContent).toBe(message);
    expect(payLink()).not.toBeNull();
    expect(document.querySelector<HTMLButtonElement>('.vc-order button')!.disabled).toBe(false);
    expect(sessionStorage.getItem('vc_checkout_token')).toBe('ct');
    statuses = [paid];
    await settle(2000);
    expect(text()).toContain('Оплата прошла успешно');
  });

  it('the link disappears before the final status: no promise of tickets, checks every 5 s until it comes', async () => {
    statuses = [unpaid];
    start('?checkout_token=ct');
    await settle();
    await settle(3 * 60_000);
    expect(payLink()).not.toBeNull();
    statuses = [{ ...unpaid, payment_url: null }];
    await settle(10_000);
    expect(payLink()).toBeNull();
    expect(text()).toContain('Время на оплату заканчивается, мы проверяем заказ.');
    expect(text()).not.toMatch(/билет/i);
    const n = reads();
    await settle(20_000);
    expect(reads()).toBe(n + 4);
    statuses = [{ ...unpaid, payment_url: null, status: 'expired' }];
    await settle(5_000);
    expect(text()).toContain('Время на оплату истекло');
  });

  it('that state has a limit of 45 minutes and still never promises tickets', async () => {
    statuses = [unpaid];
    await reload();
    statuses = [{ ...unpaid, payment_url: null }];
    await settle(46 * 60_000);
    const n = reads();
    await settle(60_000);
    expect(reads()).toBe(n);
    expect(text()).toContain('мы проверяем заказ');
    expect(text()).not.toMatch(/билет/i);
  });

  it('the pay link is not clickable while the order is being cancelled', async () => {
    statuses = [unpaid];
    await reload();
    let answer!: (r: Response) => void;
    const plain = globalThis.fetch;
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => (String(input).endsWith('/cancel') ? new Promise<Response>((r) => (answer = r)) : plain(input, init)));
    await cancel();
    expect(payLink()).toBeNull();
    expect(document.querySelector('.vc-order a.vc-btn')!.getAttribute('aria-disabled')).toBe('true');
    answer(json({ error: { code: 'x', message: '' } }, 503));
    await settle();
    expect(payLink()).not.toBeNull();
  });

  it('links to the event of the order by its slug in the page language, not to the remembered one', async () => {
    sessionStorage.setItem('vc_checkout_token', 'other');
    sessionStorage.setItem('vc_last_event', JSON.stringify({ path: '/event/other/', name: 'Другое' }));
    statuses = [{ ...pending, status: 'expired', event: { ...unpaid.event, slug: 'premera' } }];
    start('?checkout_token=ct', '/he/event/{slug}/');
    await settle();
    expect(document.querySelector('.vc-order a.vc-btn')!.getAttribute('href')).toBe('/he/event/premera/');
    unmount(component!);
    sessionStorage.setItem('vc_checkout_token', 'other');
    sessionStorage.setItem('vc_last_event', JSON.stringify({ path: '/event/other/', name: 'Другое' }));
    statuses = [{ ...pending, status: 'expired' }];
    start('?checkout_token=ct');
    await settle();
    expect(document.querySelector('.vc-order a.vc-btn')!.getAttribute('href')).toBe('/upcoming-events/');
  });

  it('the three languages carry the same keys', () => {
    for (const d of [en, he]) {
      expect(Object.keys(d.orderStatus)).toEqual(Object.keys(ru.orderStatus));
      expect(Object.keys(d.modal)).toEqual(Object.keys(ru.modal));
      expect(Object.keys(d.modal.unpaid)).toEqual(Object.keys(ru.modal.unpaid));
    }
  });
});
