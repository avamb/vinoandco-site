/**
 * Advanced matching helpers. No side effects on load: safe to import in
 * server-side rendering (window and document are touched only inside functions).
 */
import { trackingAllowed } from './consent.ts';

let pixelId = '';

/** Remembers the id of the pixel that tracking.ts loaded. */
export function setMatchPixelId(id: string) {
  pixelId = id;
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
export function normPhone(v: string | undefined) {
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
