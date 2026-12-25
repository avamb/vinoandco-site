import { describe, expect, it } from 'vitest';
import { eventSalesState, leadSession, sessionSalesState } from './lifecycle.ts';
import type { FeedEventDetail, FeedSession } from './types.ts';

const now = new Date('2030-01-01T10:00:00Z');
const s = (id: string, day: number, p: Partial<FeedSession> = {}) => ({ id, start_at: `2030-01-${String(day).padStart(2, '0')}T18:00:00Z`, end_at: null, status: 'scheduled', sales_state: 'open', tiers: [], ...p }) as unknown as FeedSession;
const event = (...sessions: FeedSession[]) => ({ sessions }) as unknown as FeedEventDetail;

describe('leadSession', () => {
  it.each<[string, FeedSession[], string]>([
    ['a cancelled first date', [s('a', 5, { status: 'cancelled', sales_state: 'cancelled' }), s('b', 6)], 'b'],
    ['a cancelled first date the feed still calls open', [s('a', 5, { status: 'cancelled' }), s('b', 6)], 'b'],
    ['a sold-out first date', [s('a', 5, { sales_state: 'sold_out' }), s('b', 6)], 'b'],
    ['a first date not on sale yet', [s('a', 5, { sales_state: 'soon' }), s('b', 6)], 'b'],
    ['unsorted dates', [s('b', 6), s('a', 5)], 'a'],
    ['nothing on sale: first not cancelled', [s('a', 5, { status: 'cancelled' }), s('b', 6, { sales_state: 'sold_out' }), s('c', 7, { sales_state: 'soon' })], 'b'],
    ['all cancelled: the first', [s('a', 5, { status: 'cancelled' }), s('b', 6, { status: 'cancelled' })], 'a'],
    ['a finished date', [s('old', 1, { start_at: '2029-12-20T18:00:00Z' }), s('b', 6)], 'b'],
  ])('%s', (_n, sessions, id) => {
    expect(leadSession(event(...sessions), now)?.id).toBe(id);
  });
  it('the event is on sale only when the session it opens on is', () => {
    const cancelledButOpen = event(s('a', 5, { status: 'cancelled' }), s('b', 6, { sales_state: 'sold_out' }));
    expect(eventSalesState(cancelledButOpen, now)).toBe('sold_out');
    expect(sessionSalesState(s('a', 5, { status: 'cancelled' }), now)).toBe('cancelled');
  });
});
