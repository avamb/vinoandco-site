<script lang="ts">
  /**
   * Purchase modal for general admission: a copy of the WordPress `vino-modal`
   * (plugin vino-purchase-flow-ux, spec 62 §5.1). Steps: "Select ticket"
   * (category) → "Your details" (quantity, name, phone, e-mail, promo code,
   * mailing tick) → PAY: one `checkout/start` call holds the places, creates
   * the order and the AllPay page, then the browser goes there. "Seats are
   * reserved for 19 minutes" is static text, as on WordPress: nothing is held
   * before PAY.
   *
   * When the live event detail offers shop goods for the session, "Your
   * details" leads to one more step, "Add to your order", and PAY is there.
   * Without goods the flow is exactly the WordPress one.
   *
   * Every platform call goes through src/arena/; the rules (offered categories,
   * quantity cap, price steps, idempotency keys) live in src/arena/cart.ts, the
   * goods rules in src/arena/shop.ts.
   */
  import { onMount, tick } from 'svelte';
  import { createArenaClient, ArenaApiError, ArenaNetworkError } from '../../arena/client.ts';
  import { readAttribution } from '../../arena/attribution.ts';
  import { buildBuyerContext } from '../../arena/buyer-context.ts';
  import { createAttemptKeys, EMAIL_RE, gaItems, isSellable, isSoldOut, localTotal, maxQuantity, offeredTiers, stepHint } from '../../arena/cart.ts';
  import { fitSelection, offersForSession, shopItems, shopLines, shopTotal, withStock, type ShopSelection } from '../../arena/shop.ts';
  import type { CheckoutStartRequest, FeedEventDetail, FeedSession, FeedTier, PricingBreakdown, ShopOffers } from '../../arena/types.ts';
  import { CHECKOUT_TOKEN_KEY, LAST_EVENT_KEY, errorKey, fmt, goodsErrorKey, isPaymentInProgress, isPromoError, nav, paymentLink, type ErrorKey, type GoodsErrorKey } from '../../lib/purchase.ts';
  import { viewOf } from '../../lib/order-status.ts';
  import { readConsent } from '../../scripts/consent.ts';
  import { trackAddToCart, trackBeginCheckout } from '../../scripts/analytics.ts';
  import { setAdvancedMatching } from '../../scripts/matching.ts';
  import { funnelSessionOpen, funnelStep } from '../../scripts/funnel.ts';
  import GoodsStep from './GoodsStep.svelte';

  type Strings = {
    selectTitle: string; contactTitle: string; close: string; category: string; choose: string; soldOutSuffix: string;
    selectCategory: string; next: string; qty: string; timer: string; fullName: string; fullNamePlaceholder: string;
    phone: string; phonePlaceholder: string; email: string; promoToggle: string; promoPlaceholder: string; promoApply: string;
    promoChecking: string; promoApplied: string; promoLine: string; promoRemove: string; promoWait: string; pay: string;
    processing: string; qtyLess: string; qtyMore: string; back: string; ticket: string; pcs: string; stepLeft: string; fillRequired: string; invalidEmail: string;
    priceError: string; consent: string; consentTerms: string; consentPrivacy: string; priceChanged: string; categoryGone: string; noTickets: string;
    unpaid: { text: string; pay: string; cancel: string; cancelling: string; inProgress: string; error: string; paid: string; changed: string; closed: string; view: string };
    marketing: { label: string; labelNoOrg: string; discount: string; note: string };
    errors: Record<ErrorKey, string>;
    goods: { title: string; intro: string; age: string; skip: string; less: string; more: string; total: string; errors: Record<GoodsErrorKey, string> };
  };

  interface Props {
    t: Strings;
    lang: 'ru' | 'en' | 'he';
    intl: string;
    eventId: string;
    eventName: string;
    /** Site path of the event page (kept for the order status page's links). */
    eventPath: string;
    sessions: FeedSession[];
    apiBase: string;
    feedToken: string;
    /** Absolute address of the order status page in the purchase language. */
    returnUrl: string;
    /** Session preselected on the page. */
    sessionId: string;
  }
  let { t, lang, intl, eventId, eventName, eventPath, sessions: initialSessions, apiBase, feedToken, returnUrl, sessionId }: Props = $props();

  // svelte-ignore state_referenced_locally
  const client = createArenaClient({ apiBase, feedToken, timeoutMs: 30_000 });
  const keys = createAttemptKeys();

  // svelte-ignore state_referenced_locally
  let sessions = $state<FeedSession[]>(initialSessions);
  let open = $state(false);
  let step = $state<'selection' | 'contacts' | 'goods'>('selection');
  // svelte-ignore state_referenced_locally
  let selectedSessionId = $state(sessionId);
  let tierId = $state('');
  let qty = $state(1);
  let fullName = $state('');
  let phone = $state('');
  let email = $state('');
  let fieldErrors = $state<{ category?: string; name?: boolean; phone?: boolean; email?: string }>({});
  let stepError = $state('');
  let paying = $state(false);
  let boxEl = $state<HTMLElement | null>(null);
  /** The button that opened the dialog: focus goes back to it on close (WCAG 2.4.3). */
  let opener: HTMLElement | null = null;

  let promoOpen = $state(false);
  let promoInput = $state('');
  let promoCode = $state<string | null>(null);
  let promoQuote = $state<PricingBreakdown | null>(null);
  let promoBusy = $state(false);
  let promoResult = $state<{ ok: boolean; text: string } | null>(null);
  let requoteTimer: ReturnType<typeof setTimeout> | null = null;

  let marketingTicked = $state(false);
  let marketingDiscount = $state(true);
  let consentTicked = $state(false);
  /** Total the platform answered with 409 checkout.price_changed, confirmed by the next PAY. */
  let confirmed = $state.raw<{ total: number; cart: string } | null>(null);

  /** `shop_offers` of the live event detail; the built page never offers goods. */
  let eventOffers = $state.raw<ShopOffers | null>(null);
  let goodsNow = $state(Date.now());
  let chosen = $state<ShopSelection>({});
  let ageConfirmed = $state(false);
  let ageError = $state(false);

  /** The unpaid order of this event found when the dialog opened; `link` is where it can be continued. */
  let unpaid = $state<{ token: string; state: 'pending' | 'paid' | 'changed' | 'closed'; link: string } | null>(null);
  let cancelling = $state(false);
  let cancelMessage = $state('');
  /** Back from the payment page: PAY waits for the state of the order it created. */
  let checking = $state(false);
  let checkTimer: ReturnType<typeof setTimeout> | null = null;
  /** The order the current attempt key created: once that order is over, the key must not bring it back. */
  let keyToken: string | null = null;
  /** Grows on every open and close: an answer that belongs to another opening is dropped. */
  let opening = 0;
  let reads = 0;
  let lastRead = 0;
  /** Event data that came while a payment was being created: applied only if the buyer stays here. */
  let deferred: FeedEventDetail | null = null;
  /** The chosen category went off sale: the buyer picks the next one, the dialog never does. */
  let categoryLost = false;

  const session = $derived(sessions.find((s) => s.id === selectedSessionId));
  const tiers = $derived(session ? offeredTiers(session) : []);
  const sellable = $derived(tiers.filter(isSellable));
  const needsPicker = $derived(sellable.length > 1);
  const unavailable = $derived(sellable.length === 0);
  const payOff = $derived(paying || cancelling || checking || unavailable);
  const message = $derived(unavailable ? t.noTickets : stepError);
  const tier = $derived<FeedTier | undefined>(tiers.find((x) => x.id === tierId));
  const cap = $derived(tier ? maxQuantity(tier) : 1);
  const local = $derived(tier ? localTotal(tier, qty, session?.service_fee_percent) : null);
  const total = $derived(promoCode && promoQuote ? promoQuote.total : (local?.total ?? 0));
  const currency = $derived(tier?.currency ?? 'ILS');
  const offers = $derived(session && tier && tier.admits !== false ? offersForSession(eventOffers, session.id, currency, goodsNow) : null);
  const goodsLines = $derived(shopLines(offers, chosen));
  const goodsSum = $derived(shopTotal(goodsLines));
  const minAge = $derived(offers?.age_gate_min_age ?? null);
  /** Tickets and goods: what the buyer pays. */
  const orderTotal = $derived(total + goodsSum);
  /** What the order consists of: a confirmed total counts only for the cart it was given for. */
  const cartKey = $derived(JSON.stringify([selectedSessionId, tierId, qty, promoCode, marketingTicked, marketingDiscount, goodsLines.map((l) => [l.variantId, l.quantity])]));
  const confirmedTotal = $derived(confirmed?.cart === cartKey ? confirmed.total : null);
  /** The total shown with goods and sent by PAY. */
  const payTotal = $derived(confirmedTotal ?? orderTotal);
  const hint = $derived(tier ? stepHint(tier) : null);
  const optin = $derived(session?.marketing_optin?.enabled ? session.marketing_optin : null);
  const consentBlock = $derived((session?.consent ?? {}) as { required?: boolean; terms_url?: string; privacy_url?: string });

  function money(minor: number, cur = currency): string {
    return new Intl.NumberFormat(intl, { style: 'currency', currency: cur, currencyDisplay: 'code', maximumFractionDigits: minor % 100 ? 2 : 0 }).format(minor / 100);
  }

  const summary = $derived.by(() => {
    if (!tier) return '';
    const parts = [t.ticket];
    if (qty > 1) parts.push(`${qty} ${t.pcs}`);
    if (total > 0 || tier.pricing_mode === 'free') parts.push(money(total));
    if (hint && qty <= hint.left) parts.push(fmt(t.stepLeft, hint.left, money(hint.nextPrice)));
    return parts.join(' · ');
  });

  function optionLabel(x: FeedTier): string {
    let label = x.name;
    if (x.pricing_mode === 'fixed') label += ` — ${money(x.current_price, x.currency)}`;
    if (isSoldOut(x) || !x.is_open) label += ` ${t.soldOutSuffix}`;
    return label;
  }

  function marketingLabel(): string {
    if (!optin) return '';
    let s = optin.org_name ? t.marketing.label.replace('{org}', optin.org_name) : t.marketing.labelNoOrg;
    const d = optin.discount;
    if (d && marketingDiscount) {
      const value = d.type === 'percent' ? `${d.value} %` : money(d.value, d.currency ?? currency);
      s += ' ' + t.marketing.discount.replace('{discount}', value);
    }
    return s;
  }

  function resetForm() {
    stepError = '';
    fieldErrors = {};
    qty = 1;
    promoOpen = false;
    promoInput = '';
    promoCode = null;
    promoQuote = null;
    promoResult = null;
    paying = false;
    confirmed = null;
    chosen = {};
    ageConfirmed = false;
    ageError = false;
    keyToken = null;
    keys.reset();
  }

  function item() {
    return { id: tier?.id ?? eventId, name: eventName, price: tier?.current_price ?? 0, quantity: qty };
  }

  function showContacts() {
    step = 'contacts';
    funnelStep(client, 'seats_chosen', eventId, selectedSessionId);
    trackAddToCart(item(), total, currency);
  }

  async function openFor(id: string) {
    opener = (document.activeElement as HTMLElement | null) ?? null;
    // A date that is no longer on sale stays unavailable: another date is never put in its place.
    selectedSessionId = id || sessionId || (sessions[0]?.id ?? '');
    resetForm();
    tierId = '';
    categoryLost = false;
    deferred = null;
    unpaid = null;
    cancelling = false;
    cancelMessage = '';
    stopChecking();
    const mine = ++opening;
    open = true;
    document.body.classList.add('vino-modal-open');
    funnelSessionOpen(client, eventId, selectedSessionId);
    pickDefault();
    step = needsPicker ? 'selection' : 'contacts';
    if (step === 'contacts') showContacts();
    void readUnpaid(mine);
    await tick();
    focusFirst();
    // Fresh places and prices: the page was built minutes ago (spec 62 §9: availability is read only here).
    await refresh(mine);
  }

  async function refresh(mine: number, cache?: RequestCache) {
    const read = ++reads;
    try {
      const fresh = await client.getEvent(eventId, cache ? { cache } : {});
      if (mine !== opening || read < lastRead) return;
      lastRead = read;
      if (paying) {
        deferred = fresh;
        return;
      }
      setOffers(fresh?.shop_offers ?? null);
      await applySessions(fresh);
    } catch {
      /* keep the built data */
    }
  }

  async function applySessions(fresh: FeedEventDetail | null) {
    if (!fresh?.sessions) return;
    sessions = fresh.sessions;
    pickDefault();
    await settleCategory();
    if (qty > cap) qty = cap;
  }

  /** The payment did not start: now the data that came meanwhile may change the steps. */
  async function applyDeferred() {
    const fresh = deferred;
    deferred = null;
    if (!fresh || !open) return;
    // Offers already on screen may carry the platform's newer answer about the goods.
    if (!eventOffers) setOffers(fresh.shop_offers ?? null);
    await applySessions(fresh);
  }

  function pickDefault() {
    if (!tierId && !categoryLost && sellable.length === 1) tierId = sellable[0].id;
  }

  function canPay(): boolean {
    return Boolean(session && tier && isSellable(tier));
  }

  /**
   * The chosen category went off sale while another still sells: the buyer goes
   * back to the choice and reads why. When none sells, `message` says so and
   * the buttons are off.
   */
  async function settleCategory() {
    if (canPay() || unavailable) return;
    if (tierId) {
      tierId = '';
      categoryLost = true;
      stepError = t.categoryGone;
      if (requoteTimer) clearTimeout(requoteTimer);
    }
    if (step !== 'selection') {
      step = 'selection';
      await tick();
      if (boxEl) boxEl.scrollTop = 0;
      focusFirst();
    }
  }

  /** An order of this event left unpaid in this tab. Never holds the form up; any error means no notice. */
  async function readUnpaid(mine: number, returned = false) {
    try {
      const token = sessionStorage.getItem(CHECKOUT_TOKEN_KEY);
      if (!token) return;
      const s = await client.checkoutStatus(token);
      // Another token by now: PAY has just created a new order.
      if (mine !== opening || sessionStorage.getItem(CHECKOUT_TOKEN_KEY) !== token) return;
      if (s.event?.event_id !== eventId) return;
      const v = viewOf(s.status);
      const link = paymentLink(s.payment_url);
      const closed = v === 'cancelled' || v === 'expired';
      if (closed) forgetToken(token);
      if (closed || v === 'paid' || v === 'refunded') forgetKey(token);
      if (v === 'pending') {
        if (link) unpaid = { token, state: 'pending', link };
        else if (returned) unpaid = null;
      } else if (returned) {
        cancelMessage = '';
        unpaid = { token, state: closed ? 'closed' : v === 'paid' ? 'paid' : 'changed', link: returnUrl };
        // Its places are back on sale. PAY does not wait for this read.
        if (closed) void refresh(mine, 'no-store');
      }
    } catch {
      /* no notice */
    }
  }

  function stopChecking() {
    checking = false;
    if (checkTimer) clearTimeout(checkTimer);
    checkTimer = null;
  }

  /** The page came back from the browser's back-forward cache with the dialog open. */
  async function onReturn() {
    paying = false;
    if (open) {
      const mine = opening;
      stopChecking();
      checking = true;
      checkTimer = setTimeout(stopChecking, 3_000);
      await readUnpaid(mine, true);
      if (mine !== opening) return;
      stopChecking();
    }
    if (!paying) await applyDeferred();
  }

  function forgetKey(token: string) {
    if (keyToken !== token) return;
    keyToken = null;
    keys.reset();
  }

  function forgetToken(token: string) {
    try {
      if (sessionStorage.getItem(CHECKOUT_TOKEN_KEY) === token) sessionStorage.removeItem(CHECKOUT_TOKEN_KEY);
    } catch {
      /* storage blocked */
    }
  }

  async function cancelUnpaid() {
    if (!unpaid || cancelling || paying) return;
    const { token } = unpaid;
    const mine = opening;
    cancelling = true;
    cancelMessage = '';
    try {
      const r = await client.cancelCheckout(token);
      const v = viewOf(r.status);
      const closed = v === 'cancelled' || v === 'expired';
      if (closed) forgetToken(token);
      if (mine !== opening) return;
      if (closed || v === 'paid' || v === 'refunded') forgetKey(token);
      cancelling = false;
      if (v === 'pending') {
        cancelMessage = t.unpaid.error;
      } else if (closed) {
        unpaid = null;
        // The button that had the focus is gone.
        await tick();
        boxEl?.focus();
        await refresh(mine, 'no-store');
      } else {
        // Paid after all (or being checked): the order status page shows it.
        unpaid = { token, state: v === 'paid' ? 'paid' : 'changed', link: returnUrl };
      }
    } catch (e) {
      if (mine !== opening) return;
      cancelling = false;
      cancelMessage = isPaymentInProgress(e) ? t.unpaid.inProgress : t.unpaid.error;
    }
  }

  const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  function focusables(): HTMLElement[] {
    return boxEl ? Array.from(boxEl.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null) : [];
  }

  /** Move focus into the dialog: the first field, else the first control. */
  function focusFirst() {
    const fields = focusables().filter((el) => el.matches('select, input:not([readonly]), textarea'));
    (fields[0] ?? focusables()[0] ?? boxEl)?.focus();
  }

  function close() {
    open = false;
    opening++;
    document.body.classList.remove('vino-modal-open');
    if (requoteTimer) clearTimeout(requoteTimer);
    const back = opener;
    opener = null;
    if (back?.isConnected) setTimeout(() => back.focus(), 0);
  }

  /** Keep Tab inside the dialog (WCAG 2.1.2 and 2.4.3). */
  function trapTab(e: KeyboardEvent) {
    const items = focusables();
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || !boxEl?.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !boxEl?.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  }

  function next() {
    stepError = '';
    fieldErrors = {};
    if (unavailable) return;
    if (!tier) {
      fieldErrors = { category: t.selectCategory };
      return;
    }
    if (!isSellable(tier) || (tier.pricing_mode === 'fixed' && tier.current_price <= 0)) {
      stepError = tier.pricing_mode === 'fixed' ? t.priceError : t.errors.unavailable;
      return;
    }
    if (qty > cap) qty = cap;
    promoCode = null;
    promoQuote = null;
    promoResult = null;
    categoryLost = false;
    showContacts();
  }

  function back() {
    if (needsPicker) step = 'selection';
    else close();
  }

  function setQty(n: number) {
    qty = Math.max(1, Math.min(cap, n));
    if (promoCode) {
      if (requoteTimer) clearTimeout(requoteTimer);
      requoteTimer = setTimeout(() => void quotePromo(promoCode!, true), 250);
    }
  }

  async function quotePromo(code: string, requote = false) {
    if (!tier || !session) return;
    const asked = tierId;
    promoBusy = true;
    if (!requote) promoResult = { ok: true, text: t.promoChecking };
    try {
      const q = await client.quote({ session_id: session.id, ga_items: gaItems(tier, qty), promo_code: code });
      if (asked !== tierId) promoResult = null;
      else if (q.promo_applied) {
        promoCode = code;
        promoQuote = q.pricing;
        promoResult = { ok: true, text: `✓ ${t.promoApplied}` };
      } else {
        promoCode = null;
        promoQuote = null;
        promoResult = { ok: false, text: t.errors.promoNotApplicable };
      }
    } catch (e) {
      promoCode = null;
      promoQuote = null;
      promoResult = { ok: false, text: t.errors[errorKey(e)] };
    } finally {
      promoBusy = false;
    }
  }

  function applyPromo() {
    const code = promoInput.trim();
    if (!code) {
      promoResult = { ok: false, text: t.promoPlaceholder };
      return;
    }
    void quotePromo(code);
  }

  function removePromo() {
    if (requoteTimer) clearTimeout(requoteTimer);
    promoCode = null;
    promoQuote = null;
    promoInput = '';
    promoResult = null;
  }

  /** New offers (or the same ones later): the selection keeps only what they still allow. */
  function setOffers(next: ShopOffers | null) {
    eventOffers = next;
    goodsNow = Date.now();
    chosen = fitSelection(offers, chosen);
  }

  /** The offers as they are now, past the browser cache. False when they could not be read. */
  async function reloadOffers(): Promise<boolean> {
    try {
      setOffers((await client.getEvent(eventId, { cache: 'no-store' }))?.shop_offers ?? null);
      return true;
    } catch {
      return false; // keep what is shown
    }
  }

  /** Goods close at `order_until`. When a chosen product has just closed, say so and stop: the order changed. */
  function goodsStillOpen(): boolean {
    const before = goodsLines.length;
    goodsNow = Date.now();
    if (goodsLines.length === before) return true;
    chosen = fitSelection(offers, chosen);
    stepError = t.goods.errors.closed;
    return false;
  }

  /** checkout.shop_items_closed does not name the product: the fresh offers do, else all goods go. */
  async function dropClosedGoods() {
    const before = goodsLines.length;
    if (!(await reloadOffers()) || goodsLines.length === before) setOffers(null);
  }

  function setGoods(variantId: string, quantity: number) {
    chosen = fitSelection(offers, { ...chosen, [variantId]: Math.max(0, quantity) });
    stepError = '';
    ageError = false;
  }

  function skipGoods() {
    chosen = {};
    void send();
  }

  async function showStep(s: 'contacts' | 'goods') {
    stepError = '';
    ageError = false;
    step = s;
    await tick();
    if (boxEl) boxEl.scrollTop = 0;
    focusFirst();
  }

  /** The platform refused the goods: fix what can be fixed and say what happened. */
  async function refuseGoods(key: GoodsErrorKey, e: ArenaApiError) {
    confirmed = null;
    if (key === 'stock') setOffers(withStock(eventOffers, e.details));
    else if (e.code === 'checkout.shop_items_closed') await dropClosedGoods();
    else if (key === 'closed') setOffers(null);
    else if (key === 'item' || key === 'changed') await reloadOffers();
    else if (key === 'age') {
      const age = Number(e.details?.age_gate_min_age);
      if (eventOffers && age > 0) eventOffers = { ...eventOffers, age_gate_min_age: age };
      ageConfirmed = false;
      ageError = true;
    }
    stepError = t.goods.errors[key];
  }

  function buildRequest(): CheckoutStartRequest {
    const c = readConsent();
    const attribution = readAttribution(sessionStorage, localStorage) ?? undefined;
    const body: CheckoutStartRequest = {
      session_id: session!.id,
      ga_items: gaItems(tier!, qty),
      buyer: { email: email.trim(), name: fullName.trim(), phone: phone.trim() },
      return_url: returnUrl,
      locale: lang,
      expected_total: payTotal,
    };
    if (goodsLines.length) {
      body.shop_items = shopItems(session!.id, goodsLines);
      body.age_confirmed = ageConfirmed;
    }
    if (promoCode) body.promo_code = promoCode;
    if (attribution) body.attribution = attribution;
    if (optin?.text_version) body.marketing_consent = { accepted: marketingTicked, text_version: optin.text_version, ...(marketingDiscount ? {} : { discount: false }) };
    body.buyer_context = buildBuyerContext({ pageUrl: location.href.split('#')[0], store: sessionStorage, cookies: document.cookie, consent: c });
    if (consentBlock.required) body.consent = { accepted: consentTicked, locale: lang };
    return body;
  }

  function matchBuyer() {
    setAdvancedMatching({ email, phone, fullName });
  }

  async function pay() {
    stepError = '';
    fieldErrors = {};
    if (!canPay()) return settleCategory();
    if (promoBusy) {
      stepError = t.promoWait;
      return;
    }
    const errs: typeof fieldErrors = {};
    if (!fullName.trim()) errs.name = true;
    if (!phone.trim()) errs.phone = true;
    if (!EMAIL_RE.test(email.trim())) errs.email = t.invalidEmail;
    if (errs.name || errs.phone || errs.email) {
      fieldErrors = errs;
      stepError = t.fillRequired;
      await tick();
      document.querySelector<HTMLElement>('#vino-booking-modal [aria-invalid="true"]')?.focus();
      return;
    }
    if (consentBlock.required && !consentTicked) {
      stepError = t.errors.consentRequired;
      return;
    }
    if (!goodsStillOpen()) return;
    if (offers) {
      await showStep('goods');
      return;
    }
    await send();
  }

  /** PAY: from "Your details" when there are no goods, else from the goods step. */
  async function send() {
    if (paying || cancelling || checking) return;
    stepError = '';
    if (!canPay()) return settleCategory();
    await submit();
    if (!paying) await applyDeferred();
  }

  async function submit() {
    ageError = false;
    if (goodsLines.length) {
      if (!goodsStillOpen()) return;
      if (minAge !== null && !ageConfirmed) {
        ageError = true;
        stepError = t.goods.errors.age;
        return;
      }
    }
    paying = true;
    keyToken = null;
    matchBuyer();
    const body = buildRequest();
    const key = keys.keyFor(body);
    try {
      const res = await client.startCheckout(body, key);
      keyToken = res.checkout_token;
      try {
        sessionStorage.setItem(CHECKOUT_TOKEN_KEY, res.checkout_token);
        sessionStorage.setItem(LAST_EVENT_KEY, JSON.stringify({ path: eventPath, name: eventName }));
      } catch {
        /* storage blocked: the return URL carries the token anyway */
      }
      // `pricing` is the tickets alone; with goods the order's total is `shop.total`.
      unpaid = null;
      const paid = body.shop_items ? (res.shop?.total ?? body.expected_total ?? orderTotal) : (res.pricing?.total ?? total);
      trackBeginCheckout(item(), paid, currency);
      nav.go(res.redirect_url);
    } catch (e) {
      if (e instanceof ArenaApiError && e.code === 'idempotency.body_mismatch') keys.reset();
      const goodsKey = body.shop_items ? goodsErrorKey(e) : null;
      if (goodsKey) {
        // PAY stays off until the goods are read again.
        await refuseGoods(goodsKey, e as ArenaApiError);
        paying = false;
        return;
      }
      if (e instanceof ArenaApiError && (e.code === 'checkout.price_changed' || e.code === 'checkout.pricing_mismatch')) {
        // 409 checkout.price_changed carries details {expected_total, actual_total, currency}.
        const d = e.details as { actual_total?: number; total?: number } | null;
        const fresh = Number(d?.actual_total ?? d?.total);
        if (Number.isFinite(fresh) && fresh > 0) {
          const cart = cartKey;
          confirmed = { total: fresh, cart };
          if (body.shop_items) await reloadOffers();
          // The fresh offers may have taken goods out: then the new total is of another order.
          stepError = cartKey === cart ? fmt(t.priceChanged, money(fresh)) : t.goods.errors.changed;
          paying = false;
          return;
        }
      }
      paying = false;
      if (isPromoError(e)) removePromo();
      if (e instanceof ArenaApiError && (e.code === 'marketing.discount_used' || e.code === 'marketing.discount_unavailable')) marketingDiscount = false;
      // A lost answer keeps its key: pressing PAY again returns the same checkout, never a second one.
      stepError = t.errors[e instanceof ArenaNetworkError ? (e.timeout ? 'timeout' : 'generic') : errorKey(e)];
    }
  }

  onMount(() => {
    const onClick = (e: Event) => {
      const el = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-vino-buy]');
      if (!el || (el as HTMLButtonElement).disabled) return;
      e.preventDefault();
      funnelStep(client, 'tickets_click', eventId);
      void openFor(el.dataset.session || sessionId);
    };
    const onKey = (e: KeyboardEvent) => {
      if (!open) return;
      if (e.key === 'Escape') close();
      else if (e.key === 'Tab') trapTab(e);
    };
    // Safari restores the page from its back-forward cache after AllPay "back": unfreeze PAY.
    const onShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      void onReturn();
    };
    document.addEventListener('click', onClick);
    window.addEventListener('keydown', onKey);
    window.addEventListener('pageshow', onShow);
    return () => {
      stopChecking();
      document.removeEventListener('click', onClick);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pageshow', onShow);
    };
  });
</script>

{#snippet orderSummary()}
  {#if summary}<div class="vino-booking-summary">{summary}{#each goodsLines as l (l.variantId)}<div class="vino-goods-line"><span><bdi>{l.title}</bdi>{`\u00a0×\u00a0${l.quantity}`}</span><span>{money(l.unitPrice * l.quantity)}</span></div>{/each}{#if goodsLines.length}<div class="vino-goods-line vino-goods-total"><span>{t.goods.total}</span><span>{money(payTotal)}</span></div>{/if}</div>{/if}
{/snippet}

{#if open}
  <div id="vino-booking-modal" role="dialog" aria-modal="true" aria-labelledby="vino-modal-title">
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="vino-modal-overlay" onclick={close}></div>
    <div class="vino-modal-box" bind:this={boxEl} tabindex="-1">
      <div class="vino-modal-header">
        <h2 id="vino-modal-title">{step === 'selection' ? t.selectTitle : step === 'goods' ? t.goods.title : t.contactTitle}</h2>
        <button type="button" class="vino-modal-close" aria-label={t.close} onclick={close}>&#x2715;</button>
      </div>

      {#if unpaid}
        <div class="vino-unpaid" role="status">
          <p>{unpaid.state === 'pending' ? t.unpaid.text : t.unpaid[unpaid.state]}</p>
          {#if unpaid.state !== 'closed'}<a href={cancelling ? undefined : unpaid.link} aria-disabled={cancelling ? 'true' : undefined}>{unpaid.state === 'pending' ? t.unpaid.pay : t.unpaid.view}</a>{/if}
          {#if unpaid.state === 'pending'}<button type="button" onclick={cancelUnpaid} disabled={cancelling || paying}>{cancelling ? t.unpaid.cancelling : t.unpaid.cancel}</button>{/if}
          {#if cancelMessage}<p class="vino-field-error" role="alert">{cancelMessage}</p>{/if}
        </div>
      {/if}

      {#if step === 'selection'}
        <div class="vino-modal-step">
          <div class="vino-modal-field">
            <label for="vino-modal-category">{t.category} <span class="vino-req">*</span></label>
            <select id="vino-modal-category" bind:value={tierId} class:vino-input-error={fieldErrors.category} aria-invalid={fieldErrors.category ? true : undefined} aria-describedby={fieldErrors.category ? "vino-err-category" : undefined} onchange={() => { if (qty > cap) qty = cap; }}>
              <option value="" disabled>{t.choose}</option>
              {#each tiers as x (x.id)}
                <option value={x.id} disabled={!isSellable(x)}>{optionLabel(x)}</option>
              {/each}
            </select>
            {#if fieldErrors.category}<div class="vino-field-error" id="vino-err-category" role="alert">{fieldErrors.category}</div>{/if}
          </div>
          {#if message}<div class="vino-step-errors" id="vino-step-error" role="alert">{message}</div>{/if}
          <button type="button" class="vino-modal-btn-primary" onclick={next} disabled={unavailable}>{t.next}</button>
        </div>
      {:else if step === 'goods'}
        <div class="vino-modal-step">
          {@render orderSummary()}
          <GoodsStep t={t.goods} {offers} {chosen} onChange={setGoods} {money} imageUrl={client.absolute} showAge={goodsLines.length > 0} {minAge} bind:ageConfirmed {ageError} disabled={paying} />
          {#if message}<div class="vino-step-errors" id="vino-step-error" role="alert">{message}</div>{/if}
          <button type="button" class="vino-modal-btn-primary" onclick={send} disabled={payOff}>{paying ? t.processing : t.pay}</button>
          {#if offers}<button type="button" class="vino-modal-back-link vino-goods-skip" onclick={skipGoods} disabled={payOff}>{t.goods.skip}</button>{/if}
          <button type="button" class="vino-modal-back-link" onclick={() => showStep('contacts')} disabled={paying}>{t.back}</button>
        </div>
      {:else}
        <div class="vino-modal-step">
          {@render orderSummary()}
          <div class="vino-modal-field">
            <label for="vino-modal-qty">{t.qty}</label>
            <div class="vino-qty-row">
              <button type="button" class="vino-qty-btn" aria-label={t.qtyLess} onclick={() => setQty(qty - 1)} disabled={qty <= 1}>&minus;</button>
              <input type="number" id="vino-modal-qty" value={qty} min="1" max={cap} readonly />
              <button type="button" class="vino-qty-btn" aria-label={t.qtyMore} onclick={() => setQty(qty + 1)} disabled={qty >= cap}>+</button>
            </div>
          </div>
          <p class="vino-modal-timer">{t.timer}</p>
          <div class="vino-modal-field">
            <label for="vino-field-fullname">{t.fullName} <span class="vino-req">*</span></label>
            <input type="text" id="vino-field-fullname" placeholder={t.fullNamePlaceholder} autocomplete="name" bind:value={fullName} onblur={matchBuyer} class:vino-input-error={fieldErrors.name} aria-required="true" aria-invalid={fieldErrors.name ? true : undefined} aria-describedby={fieldErrors.name ? "vino-step-error" : undefined} />
          </div>
          <div class="vino-modal-field">
            <label for="vino-field-phone">{t.phone} <span class="vino-req">*</span></label>
            <input type="tel" id="vino-field-phone" placeholder={t.phonePlaceholder} autocomplete="tel" dir="ltr" bind:value={phone} onblur={matchBuyer} class:vino-input-error={fieldErrors.phone} aria-required="true" aria-invalid={fieldErrors.phone ? true : undefined} aria-describedby={fieldErrors.phone ? "vino-step-error" : undefined} />
          </div>
          <div class="vino-modal-field">
            <label for="vino-field-email">{t.email} <span class="vino-req">*</span></label>
            <input type="email" id="vino-field-email" autocomplete="email" dir="ltr" bind:value={email} onblur={matchBuyer} class:vino-input-error={fieldErrors.email} aria-required="true" aria-invalid={fieldErrors.email ? true : undefined} aria-describedby={fieldErrors.email ? "vino-err-email" : undefined} />
            {#if fieldErrors.email}<div class="vino-field-error" id="vino-err-email" role="alert">{fieldErrors.email}</div>{/if}
          </div>

          {#if session?.promo_codes_available !== false}
            <div class="vino-promo-section">
              <button type="button" class="vino-promo-toggle" aria-expanded={promoOpen} onclick={() => (promoOpen = !promoOpen)}>
                <span>{t.promoToggle}</span>
                <span class="vino-promo-arrow" class:is-open={promoOpen}>&#x25be;</span>
              </button>
              {#if promoOpen}
                <div class="vino-promo-box">
                  <div class="vino-promo-row">
                    <input type="text" placeholder={t.promoPlaceholder} bind:value={promoInput} disabled={Boolean(promoCode)} aria-label={t.promoPlaceholder} />
                    <button type="button" class="vino-promo-apply" onclick={applyPromo} disabled={promoBusy || Boolean(promoCode)}>
                      {promoBusy ? '...' : promoCode ? '✓' : t.promoApply}
                    </button>
                  </div>
                  {#if promoResult}<div class="vino-promo-result" class:success={promoResult.ok && promoCode} class:error={!promoResult.ok}>{promoResult.text}</div>{/if}
                  {#if promoCode && promoQuote}
                    <div class="vino-promo-line">
                      <span>{fmt(t.promoLine, promoCode, money(promoQuote.discount, promoQuote.currency))}</span>
                      <button type="button" class="vino-promo-remove" aria-label={t.promoRemove} onclick={removePromo}>&times;</button>
                    </div>
                  {/if}
                </div>
              {/if}
            </div>
          {/if}

          {#if optin}
            <label class="vino-modal-check">
              <input type="checkbox" bind:checked={marketingTicked} />
              <span>{marketingLabel()}<small>{t.marketing.note}</small></span>
            </label>
          {/if}
          {#if consentBlock.required}
            <label class="vino-modal-check">
              <input type="checkbox" bind:checked={consentTicked} />
              <span>
                {t.consent}
                {#if consentBlock.terms_url}<a href={consentBlock.terms_url} target="_blank" rel="noopener">{t.consentTerms}</a>{/if}
                {#if consentBlock.privacy_url}<a href={consentBlock.privacy_url} target="_blank" rel="noopener">{t.consentPrivacy}</a>{/if}
              </span>
            </label>
          {/if}

          {#if message}<div class="vino-step-errors" id="vino-step-error" role="alert">{message}</div>{/if}
          <button type="button" class="vino-modal-btn-primary" onclick={pay} disabled={payOff}>{paying ? t.processing : offers ? t.next : t.pay}</button>
          {#if needsPicker}<button type="button" class="vino-modal-back-link" onclick={back}>{t.back}</button>{/if}
        </div>
      {/if}
    </div>
  </div>
{/if}
