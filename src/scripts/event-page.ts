/**
 * The event page in the browser: the date chips, the countdown line, the
 * platform funnel and the "view" event of Meta and GA4.
 */
import { createArenaClient } from '../arena/client.ts';
import { countdownText, daysUntil, type CountdownStrings } from '../lib/when.ts';
import { trackViewContent } from './analytics.ts';
import { funnelSessionOpen, funnelStep } from './funnel.ts';

/** The page is rebuilt when an event changes, not every midnight: count the days again on the visitor's day. */
function refreshCountdown() {
  document.querySelectorAll<HTMLElement>('[data-countdown]').forEach((el) => {
    const days = daysUntil(el.dataset.countdown!, el.dataset.tz);
    const text = countdownText(days, document.documentElement.lang, JSON.parse(el.dataset.strings!) as CountdownStrings);
    el.hidden = text === null;
    if (text !== null) el.textContent = `⌛${text}`;
  });
}

export function initEventPage() {
  refreshCountdown();
  const page = document.querySelector<HTMLElement>('[data-event-page]');
  const d = page?.dataset ?? {};
  const client = d.feed && d.eventId && !d.past ? createArenaClient({ apiBase: d.api || '', feedToken: d.feed }) : null;
  const blockOf = (id: string) => document.querySelector<HTMLElement>(`[data-session-block="${CSS.escape(id)}"]`);
  // Preselect the session named in ?session= (old WordPress links point at one date).
  const wanted = new URL(location.href).searchParams.get('session');
  if (client && d.eventId) {
    funnelStep(client, 'view', d.eventId);
    // One id through the whole funnel: the session, as in the platform's purchase event.
    const shown = wanted && blockOf(wanted) ? wanted : d.primarySession;
    const own = shown ? blockOf(shown)?.dataset : undefined;
    const price = own?.price && own.currency ? own : d;
    if (shown && price.price && price.currency) trackViewContent({ id: shown, name: d.eventName || '', price: Number(price.price), quantity: 1 }, price.currency);
  }
  const select = (id: string) => {
    const block = blockOf(id);
    if (!block) return;
    document.querySelectorAll<HTMLElement>('[data-session-block]').forEach((b) => (b.hidden = b !== block));
    document.querySelectorAll<HTMLElement>('[data-session-chip]').forEach((c) => {
      if (c.dataset.sessionChip === id) c.setAttribute('aria-current', 'true');
      else c.removeAttribute('aria-current');
    });
  };
  if (page && wanted) {
    select(wanted);
    if (client && d.eventId) funnelSessionOpen(client, d.eventId, wanted);
  }
  document.querySelectorAll<HTMLAnchorElement>('[data-session-chip]').forEach((chip) => {
    chip.addEventListener('click', (e) => {
      e.preventDefault();
      const id = chip.dataset.sessionChip!;
      select(id);
      history.replaceState(null, '', `?session=${encodeURIComponent(id)}`);
      if (client && d.eventId) funnelSessionOpen(client, d.eventId, id);
    });
  });
}
