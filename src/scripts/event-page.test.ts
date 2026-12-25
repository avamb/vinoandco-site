// @vitest-environment jsdom
/** The event page script against the markup of EventPage.astro. Nothing reaches the network. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../i18n/en.json';
import he from '../i18n/he.json';
import ru from '../i18n/ru.json';
import * as analytics from './analytics.ts';
import { initEventPage } from './event-page.ts';

const view = vi.spyOn(analytics, 'trackViewContent').mockImplementation(() => {});
const DICT = { ru, en, he };
let lang: keyof typeof DICT = 'ru';
const count = (iso: string) => {
  const { countdown, days, today } = DICT[lang].event;
  return `<span data-countdown="${iso}" data-tz="Asia/Jerusalem" data-strings='${JSON.stringify({ countdown, days, today })}'>built</span>`;
};

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2030-03-10T08:00:00Z') });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
  view.mockClear();
  history.replaceState(null, '', '/event/x/');
  document.documentElement.lang = lang = 'ru';
  document.body.innerHTML = `
    <article data-event-page data-primary-session="s1" data-event-id="e1" data-event-name="X" data-api="https://api.test" data-feed="tok" data-price="100" data-currency="ILS">
      <a href="?session=s1" data-session-chip="s1" aria-current="true"></a><a href="?session=s2" data-session-chip="s2"></a>
      <div data-session-block="s1" data-price="29000" data-currency="ILS">${count('2030-03-10T18:00:00Z')}</div>
      <div data-session-block="s2" data-price="31000" data-currency="ILS" hidden>${count('2030-03-11T18:00:00Z')}</div>
      ${count('2030-03-09T18:00:00Z')}
    </article>`;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('event page', () => {
  it('the page view names the session shown, with its price', () => {
    initEventPage();
    expect(view).toHaveBeenCalledTimes(1);
    expect(view).toHaveBeenCalledWith(expect.objectContaining({ id: 's1', price: 29000 }), 'ILS');
  });
  it('?session= shows and names that session; an unknown one changes nothing', () => {
    history.replaceState(null, '', '/event/x/?session=s2');
    initEventPage();
    expect(view.mock.calls[0]![0]).toMatchObject({ id: 's2', price: 31000 });
    expect(document.querySelector<HTMLElement>('[data-session-block="s2"]')!.hidden).toBe(false);
    view.mockClear();
    history.replaceState(null, '', '/event/x/?session=nope');
    initEventPage();
    expect(view.mock.calls[0]![0].id).toBe('s1');
  });
  it('counts the days again on the visitor\'s day', () => {
    initEventPage();
    const spans = [...document.querySelectorAll<HTMLElement>('[data-countdown]')];
    expect(spans.map((s) => (s.hidden ? null : s.textContent))).toEqual(['⌛Сегодня', '⌛До начала: 1 день', null]);
  });
  it.each<[keyof typeof DICT, string[]]>([
    ['ru', ['1 день', '2 дня', '5 дней', '21 день']],
    ['en', ['1 day', '2 days', '5 days', '21 days']],
    ['he', ['יום אחד', '2 ימים', '5 ימים', '21 ימים']],
  ])('the recount uses the word forms of the page language: %s', (l, words) => {
    document.documentElement.lang = lang = l;
    document.body.innerHTML = ['11', '12', '15', '31'].map((d) => count(`2030-03-${d}T18:00:00Z`)).join('');
    initEventPage();
    expect([...document.querySelectorAll('[data-countdown]')].map((s) => s.textContent)).toEqual(words.map((w) => `⌛${DICT[l].event.countdown} ${w}`));
  });
});
