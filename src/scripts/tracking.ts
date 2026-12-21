/**
 * Meta Pixel and GA4 in notice mode: loaded for every visitor unless they
 * explicitly declined in the cookie banner (spec 62 §8.1). Never included on personal pages (order status, my tickets).
 * Ids come from the build environment via data attributes on <body>.
 * A decline made on the page stops tracking at once (and on later pages).
 */
import { trackingAllowed, CONSENT_EVENT } from './consent.ts';

type Gtag = (...args: unknown[]) => void;
type Fbq = ((...args: unknown[]) => void) & { queue?: unknown[]; loaded?: boolean; version?: string; push?: unknown };

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: Gtag;
    fbq?: Fbq;
    _fbq?: Fbq;
  }
}

let loaded = false;
let pixelId = '';

function loadScript(src: string) {
  const s = document.createElement('script');
  s.async = true;
  s.src = src;
  document.head.appendChild(s);
}

function loadGa4(id: string) {
  window.dataLayer = window.dataLayer || [];
  const gtag: Gtag = function () {
    // gtag expects the arguments object itself
    // eslint-disable-next-line prefer-rest-params
    window.dataLayer!.push(arguments);
  };
  window.gtag = gtag;
  gtag('consent', 'default', { ad_storage: 'granted', analytics_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted' });
  gtag('js', new Date());
  gtag('config', id);
  loadScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`);
}

function loadPixel(id: string) {
  if (window.fbq) return;
  const fbq: Fbq = function (...args: unknown[]) {
    fbq.queue!.push(args);
  } as Fbq;
  fbq.queue = [];
  fbq.loaded = true;
  fbq.version = '2.0';
  window.fbq = fbq;
  window._fbq = fbq;
  pixelId = id;
  loadScript('https://connect.facebook.net/en_US/fbevents.js');
  fbq('init', id);
  fbq('track', 'PageView');
}

export interface MatchInput {
  email?: string;
  phone?: string;
  /** One full-name field: split at the first space into first and last name. */
  fullName?: string;
  firstName?: string;
  lastName?: string;
}

/** Lower case, trimmed; empty stays empty. */
const lower = (v: string | undefined) => (v ?? '').trim().toLowerCase();

/** Digits only, no plus. A number without a country code gets the default one (972, Israel). Under 7 digits is not sent. */
function normPhone(v: string | undefined) {
  const raw = (v ?? '').trim();
  const digits = raw.replace(/\D/g, '');
  let out: string;
  if (raw.startsWith('+') || raw.startsWith('00')) out = digits.replace(/^0+/, '');
  else if (digits.startsWith('972')) out = digits;
  else if (digits.startsWith('0')) out = '972' + digits.replace(/^0/, '');
  else out = digits ? '972' + digits : '';
  return out.length >= 7 ? out : '';
}

/** Values for fbq('init', id, {...}): normalized, empty ones left out. The pixel hashes them itself. */
export function normalizeMatch(input: MatchInput): Record<string, string> {
  let fn = lower(input.firstName);
  let ln = lower(input.lastName);
  if (!fn && !ln && input.fullName) {
    const full = input.fullName.trim().replace(/\s+/g, ' ');
    const i = full.indexOf(' ');
    fn = lower(i < 0 ? full : full.slice(0, i));
    ln = i < 0 ? '' : lower(full.slice(i + 1));
  }
  const out: Record<string, string> = {};
  const em = lower(input.email);
  const ph = normPhone(input.phone);
  if (em) out.em = em;
  if (ph) out.ph = ph;
  if (fn) out.fn = fn;
  if (ln) out.ln = ln;
  return out;
}

/**
 * Manual advanced matching: repeats init of the SAME pixel with the buyer's
 * details. No call without consent, without a loaded pixel, or with nothing to send.
 */
export function setAdvancedMatching(input: MatchInput) {
  if (!trackingAllowed() || typeof window.fbq !== 'function') return;
  const id = pixelId || document.body?.dataset.metaPixelId || '';
  if (!id) return;
  const data = normalizeMatch(input);
  if (Object.keys(data).length === 0) return;
  window.fbq('init', id, data);
}

function start() {
  if (loaded) return;
  const { ga4Id, metaPixelId } = document.body.dataset;
  loaded = true;
  if (ga4Id) loadGa4(ga4Id);
  if (metaPixelId) loadPixel(metaPixelId);
}

function stop() {
  const { ga4Id } = document.body.dataset;
  if (ga4Id) (window as unknown as Record<string, unknown>)[`ga-disable-${ga4Id}`] = true;
  if (typeof window.gtag === 'function') {
    window.gtag('consent', 'update', { ad_storage: 'denied', analytics_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
  }
  if (typeof window.fbq === 'function') window.fbq('consent', 'revoke');
}

if (trackingAllowed()) start();
window.addEventListener(CONSENT_EVENT, (e) => {
  if ((e as CustomEvent<{ granted: boolean }>).detail.granted) start();
  else stop();
});
