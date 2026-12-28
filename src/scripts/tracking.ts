/**
 * Meta Pixel and GA4 in notice mode: loaded for every visitor unless they
 * explicitly declined in the cookie banner (spec 62 §8.1). Never included on personal pages (order status, my tickets).
 * Ids come from the build environment via data attributes on <body>.
 * A decline made on the page stops tracking at once (and on later pages).
 */
import { trackingAllowed, CONSENT_EVENT } from './consent.ts';
import { setMatchPixelId } from './matching.ts';

type Gtag = (...args: unknown[]) => void;
type Fbq = ((...args: unknown[]) => void) & { queue?: unknown[]; callMethod?: (...args: unknown[]) => void; loaded?: boolean; version?: string; push?: unknown };

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: Gtag;
    fbq?: Fbq;
    _fbq?: Fbq;
  }
}

let loaded = false;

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
    // As in Meta's own snippet: fbevents.js reads the queue once, when it loads, and
    // sets callMethod. Without it every later call (AddToCart, consent revoke) is lost.
    if (fbq.callMethod) fbq.callMethod(...args);
    else fbq.queue!.push(args);
  } as Fbq;
  fbq.push = fbq;
  fbq.queue = [];
  fbq.loaded = true;
  fbq.version = '2.0';
  window.fbq = fbq;
  window._fbq = fbq;
  setMatchPixelId(id);
  loadScript('https://connect.facebook.net/en_US/fbevents.js');
  fbq('init', id);
  fbq('track', 'PageView');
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
