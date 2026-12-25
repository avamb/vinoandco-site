import { describe, expect, it } from 'vitest';
import sample from '../data/events.sample.json';
import type { EventsSnapshot } from '../arena/index.ts';
import { buildSiteEvents, formatDate } from './events.ts';
import { countdownText, daysUntil } from './when.ts';
import ru from '../i18n/ru.json';
import en from '../i18n/en.json';
import he from '../i18n/he.json';

describe('the date an event opens on', () => {
  it.each([{ status: 'cancelled', sales_state: 'cancelled' }, { status: 'scheduled', sales_state: 'sold_out' }])('a first date that is $sales_state gives way to the selling one; both dates stay', (first) => {
    const base = structuredClone(sample) as unknown as EventsSnapshot;
    const e = base.events[0]!;
    const one = e.sessions[0]!;
    e.sessions = [
      { ...one, ...first, id: 'first', start_at: '2030-03-01T18:00:00Z', end_at: null },
      { ...one, id: 'second', status: 'scheduled', sales_state: 'open', start_at: '2030-03-08T18:00:00Z', end_at: null },
    ] as unknown as typeof e.sessions;
    const { events } = buildSiteEvents({ ...base, events: [e] }, { now: new Date('2030-02-01T00:00:00Z') });
    expect(events[0]!.primary?.id).toBe('second');
    expect(events[0]!.state).toBe('open');
    expect(formatDate(events[0]!.primary!.start_at, events[0]!.timezone)).toBe('2030-03-08');
    expect(events[0]!.sessions.map((s) => s.id)).toEqual(['first', 'second']);
  });
});

describe('countdown', () => {
  const start = '2030-03-10T18:00:00Z'; // 20:00 in Jerusalem
  it.each([
    ['2030-03-10T21:59:00Z', 0], // 23:59 the same day
    ['2030-03-09T22:01:00Z', 0], // 00:01 the same day
    ['2030-03-09T21:59:00Z', 1], // 23:59 the day before
    ['2030-03-08T22:01:00Z', 1], // more than 24 h left, still tomorrow
    ['2030-03-03T10:00:00Z', 7],
    ['2030-03-10T22:01:00Z', -1],
  ])('at %s: %i', (now, days) => {
    expect(daysUntil(start, 'Asia/Jerusalem', new Date(now))).toBe(days);
  });
  it('is not disturbed by a clock change in between', () => {
    expect(daysUntil('2030-04-01T18:00:00Z', 'Asia/Jerusalem', new Date('2030-03-25T22:30:00Z'))).toBe(6);
  });
  it('says "today" in words', () => {
    expect([ru, en, he].map((l) => countdownText(0, l.event))).toEqual(['Сегодня', 'Today', 'היום']);
    expect(countdownText(1, ru.event)).toBe('До начала: 1 дней');
    expect(countdownText(-1, ru.event)).toBeNull();
  });
});
