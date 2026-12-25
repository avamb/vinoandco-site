/**
 * General-admission cart rules shared by every site's purchase modal (spec 62
 * §5.1, §5.4). Pure functions; the modal only renders what they return.
 */
import type { CheckoutStartRequest, CheckoutStartResponse, FeedSession, FeedTier, GaItem } from './types.ts';

/** The modal never sells more than this many tickets in one order (WP: max 10). */
export const MAX_TICKETS = 10;

export function isSoldOut(t: FeedTier): boolean {
  return t.available !== null && t.available !== undefined && t.available <= 0;
}

/**
 * The categories the buyer can choose: main (not add-on) categories, open and
 * with places. A closed or sold-out one is not offered while another still
 * sells; when none sells, the list stays as it is and reads "sold out".
 */
export function offeredTiers(session: Pick<FeedSession, 'tiers'>): FeedTier[] {
  const main = [...session.tiers].filter((t) => !t.is_addon).sort((a, b) => a.sort_order - b.sort_order);
  const selling = main.filter((t) => t.is_open && !isSoldOut(t));
  return selling.length ? selling : main;
}

export function isSellable(t: FeedTier): boolean {
  return t.is_open && !isSoldOut(t) && (t.pricing_mode === 'fixed' || t.pricing_mode === 'free');
}

/** The id of the category the price step continues in (П-4), or null. */
export function nextStepTierId(t: FeedTier): string | null {
  return t.price_step?.next_tier_id ?? null;
}

/**
 * Most tickets the buyer may pick: 10, the category's free places, plus the
 * next price step when the platform names it (П-4). Without the next step's
 * id an order cannot spill over, so it stops at the places of this step.
 */
export function maxQuantity(t: FeedTier, max = MAX_TICKETS): number {
  const own = t.available ?? t.capacity ?? max;
  if (nextStepTierId(t) && t.price_step?.remaining_at_price !== null && t.price_step?.remaining_at_price !== undefined) {
    // The next step's own free places are not in the feed; the platform refuses an over-order with 409.
    return Math.max(1, max);
  }
  return Math.max(1, Math.min(max, own));
}

/** How a quantity splits between this price step and the next one. */
export function splitQuantity(t: FeedTier, qty: number): { own: number; next: number } {
  const remaining = t.price_step?.remaining_at_price;
  if (!nextStepTierId(t) || remaining === null || remaining === undefined || qty <= remaining) return { own: qty, next: 0 };
  return { own: Math.max(0, remaining), next: qty - Math.max(0, remaining) };
}

/** The ga_items of one category line (two lines when the order crosses a price step). */
export function gaItems(t: FeedTier, qty: number): GaItem[] {
  const s = splitQuantity(t, qty);
  const items: GaItem[] = [];
  if (s.own > 0) items.push({ tier_id: t.id, quantity: s.own });
  const next = nextStepTierId(t);
  if (s.next > 0 && next) items.push({ tier_id: next, quantity: s.next });
  return items;
}

/**
 * Price the buyer sees before a quote (minor units): price steps, then the
 * channel's service fee with the platform's basis-point floor
 * (hcheckout.ComputePricingLines). The platform re-prices on start; a promo
 * total always comes from `checkout/quote`.
 */
export function localTotal(t: FeedTier, qty: number, serviceFeePercent = '0'): { subtotal: number; fee: number; total: number } {
  const s = splitQuantity(t, qty);
  const nextPrice = t.price_step?.next_price ?? t.current_price;
  const subtotal = t.current_price * s.own + nextPrice * s.next;
  const bp = Math.round((parseFloat(serviceFeePercent) || 0) * 100);
  const fee = Math.floor((subtotal * bp) / 10_000);
  return { subtotal, fee, total: subtotal + fee };
}

/** "N left at this price, then X": only for a real step with few places left (WP chainLeft = 10). */
export function stepHint(t: FeedTier, threshold = 10): { left: number; nextPrice: number } | null {
  const ps = t.price_step;
  if (!ps || ps.remaining_at_price === null || ps.remaining_at_price === undefined) return null;
  if (ps.remaining_at_price <= 0 || ps.remaining_at_price > threshold) return null;
  return { left: ps.remaining_at_price, nextPrice: ps.next_price };
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * One Idempotency-Key per submission of a site form: the same request sent again
 * (double click, lost answer) keeps its key, a changed one gets a new key,
 * because the platform answers a reused key with another body with
 * 409 idempotency.body_mismatch. Purchases use `createStartAttempts`.
 */
export function createAttemptKeys(newKey: () => string = defaultKey) {
  let current: { key: string; fingerprint: string } | null = null;
  return {
    keyFor(body: unknown): string {
      const fingerprint = JSON.stringify(body);
      if (!current || current.fingerprint !== fingerprint) current = { key: newKey(), fingerprint };
      return current.key;
    },
    /** Forget the key: the next attempt is a new one even with the same body. */
    reset() {
      current = null;
    },
  };
}

/** After a lost answer the same order is the same attempt for this long. */
export const START_ATTEMPT_TTL_MS = 10 * 60 * 1000;

export interface StartAttempt {
  readonly key: string;
  /** The request exactly as first sent. */
  readonly body: CheckoutStartRequest;
}

interface KeptAttempt extends StartAttempt {
  match: string;
  /** Until when it may be sent again, unless an answer came. */
  until: number;
  lost: boolean;
  /** The order the platform answered with; sent again only from a restored page. */
  accepted: { token: string; until: number; restored: boolean } | null;
}

/**
 * What an attempt is recognised by: the order part of the body. Ad cookies,
 * click ids and attribution change by themselves between two presses, so they
 * are left out; the tracking choice stays. The order of the lines does not matter.
 */
function orderPart(body: CheckoutStartRequest): string {
  const { attribution: _attribution, buyer_context, ...order } = body;
  return JSON.stringify({ ...order, tracking_consent: buyer_context?.tracking_consent }, (_k, v: unknown) =>
    Array.isArray(v) ? v.map((x) => JSON.stringify(x)).sort() : v,
  );
}

/**
 * One payment attempt = one Idempotency-Key and one frozen body (§5.4). An
 * answer can be lost after the platform created the order: the next press for
 * the same order sends the very same request and gets the same checkout, never
 * a second one (another body under one key is 409 idempotency.body_mismatch).
 * Memory only: the body names the buyer.
 */
export function createStartAttempts(deps: { now?: () => number; newKey?: () => string } = {}) {
  const now = deps.now ?? Date.now;
  const newKey = deps.newKey ?? defaultKey;
  let current: KeptAttempt | null = null;

  function kept(body: CheckoutStartRequest): KeptAttempt | null {
    if (!current || current.match !== orderPart(body)) return null;
    const a = current.accepted;
    const usable = a ? a.restored && now() < a.until : now() <= current.until;
    return usable ? current : null;
  }

  return {
    /** The kept attempt when it is for this very order, else a new one. */
    take(body: CheckoutStartRequest): StartAttempt {
      const same = kept(body);
      if (same) return same;
      current = { key: newKey(), body: JSON.parse(JSON.stringify(body)) as CheckoutStartRequest, match: orderPart(body), until: now() + START_ATTEMPT_TTL_MS, lost: false, accepted: null };
      return current;
    },
    /** Token of the order this body would get again: ask for its status first, only an unpaid one may be sent again. */
    answeredToken(body: CheckoutStartRequest): string | null {
      return kept(body)?.accepted?.token ?? null;
    },
    /** 2xx: over, unless the browser restores this page from its back-forward cache. */
    accepted(attempt: StartAttempt, res: Pick<CheckoutStartResponse, 'checkout_token' | 'expires_at'>) {
      if (current !== attempt) return;
      current.accepted = { token: res.checkout_token, until: Date.parse(res.expires_at) || 0, restored: false };
    },
    /**
     * No answer (`status` null) or a refusal. 408, 425 and 429 are refused before the platform looks
     * at the key and a 5xx may come after the order was created: neither settles the attempt.
     */
    failed(attempt: StartAttempt, status: number | null) {
      if (current !== attempt) return;
      if (status !== null && status < 500 && status !== 408 && status !== 425 && status !== 429) {
        current = null;
      } else if (!current.lost) {
        current.lost = true;
        current.until = now() + START_ATTEMPT_TTL_MS;
      }
    },
    /** The page came back from the back-forward cache. */
    restored() {
      if (current?.accepted) current.accepted.restored = true;
    },
    /** The order with this token is closed: it must never be answered again. */
    closed(token: string) {
      if (current?.accepted?.token === token) current = null;
    },
  };
}

function defaultKey(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
