import { describe, it, expect } from 'vitest';
import { captureAttribution, readAttribution, clearLongAttribution, ATTRIBUTION_KEY } from './attribution.ts';

function mem() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  };
}
const t0 = new Date('2026-11-01T10:00:00Z');

describe('long-lived attribution', () => {
  it('a new tab reads the localStorage copy without expires_at', () => {
    const local = mem();
    captureAttribution(new URL('https://x/?utm_source=fb&sl=r1'), mem(), t0, ATTRIBUTION_KEY, { store: local, allowed: true });
    const a = readAttribution(mem(), local, new Date('2026-11-10T10:00:00Z'))!;
    expect(a.utm_source).toBe('fb');
    expect(a.ref).toBe('r1');
    expect(Object.keys(a)).not.toContain('expires_at');
  });
  it('expires after 90 days and is removed', () => {
    const local = mem();
    captureAttribution(new URL('https://x/?utm_source=fb'), mem(), t0, ATTRIBUTION_KEY, { store: local, allowed: true });
    expect(readAttribution(mem(), local, new Date('2027-01-30T09:00:00Z'))).not.toBeNull();
    expect(readAttribution(mem(), local, new Date('2027-01-30T10:00:01Z'))).toBeNull();
    expect(local.m.has(ATTRIBUTION_KEY)).toBe(false);
  });
  it('ad placement and ids from the link are kept', () => {
    const a = captureAttribution(new URL('https://x/?utm_source=ig&placement=Instagram_Reels&campaign_id=1&adset_id=2&ad_id=3'), mem(), t0)!;
    expect(a.utm_source).toBe('ig');
    expect(a.placement).toBe('Instagram_Reels');
    expect(a.campaign_id).toBe('1');
    expect(a.adset_id).toBe('2');
    expect(a.ad_id).toBe('3');
    expect(a.first).toMatchObject({ placement: 'Instagram_Reels', campaign_id: '1', adset_id: '2', ad_id: '3' });
  });
  it('first keeps the ad ids of the first touch after a later one', () => {
    const tab = mem();
    captureAttribution(new URL('https://x/?utm_source=ig&ad_id=3'), tab, t0);
    const a = captureAttribution(new URL('https://x/?utm_source=newsletter&ad_id=9'), tab, t0)!;
    expect(a.ad_id).toBe('9');
    expect(a.first?.ad_id).toBe('3');
  });
  it('a value longer than 200 characters is cut', () => {
    const long = 'a'.repeat(300);
    const a = captureAttribution(new URL(`https://x/?placement=${long}`), mem(), t0)!;
    expect(a.placement).toHaveLength(200);
  });
  it('fbclid without labels becomes facebook/fbclid', () => {
    const a = captureAttribution(new URL('https://x/?fbclid=abc'), mem(), t0)!;
    expect(a.utm_source).toBe('facebook');
    expect(a.utm_medium).toBe('fbclid');
  });
  it('utm labels win over fbclid', () => {
    const a = captureAttribution(new URL('https://x/?fbclid=abc&utm_source=newsletter'), mem(), t0)!;
    expect(a.utm_source).toBe('newsletter');
    expect(a.utm_medium).toBeUndefined();
  });
  it('declined: no localStorage write; clear removes it', () => {
    const local = mem();
    captureAttribution(new URL('https://x/?utm_source=fb'), mem(), t0, ATTRIBUTION_KEY, { store: local, allowed: false });
    expect(local.m.size).toBe(0);
    local.setItem(ATTRIBUTION_KEY, '{}');
    clearLongAttribution(local);
    expect(local.m.size).toBe(0);
  });
});

describe('bare fbclid against a Meta campaign', () => {
  const ad = new URL('https://x/?utm_source=ig&utm_campaign=nov&ad_id=3');
  const bare = new URL('https://x/?fbclid=abc');
  const day = (n: number) => new Date(t0.getTime() + n * 24 * 60 * 60 * 1000);

  it('does not replace it, in the same tab or a new one, and does not prolong it', () => {
    const tab = mem();
    const local = mem();
    const long = { store: local, allowed: true };
    captureAttribution(ad, tab, t0, ATTRIBUTION_KEY, long);
    const stored = local.m.get(ATTRIBUTION_KEY);
    for (const s of [tab, mem()]) {
      const a = captureAttribution(bare, s, day(89), ATTRIBUTION_KEY, long)!;
      expect(a.utm_campaign).toBe('nov');
      expect(a.ad_id).toBe('3');
      expect(readAttribution(s, null)!.utm_campaign).toBe('nov');
    }
    expect(local.m.get(ATTRIBUTION_KEY)).toBe(stored);
  });
  it('finds an ad opened in another tab', () => {
    const tab = mem();
    const long = { store: mem(), allowed: true };
    captureAttribution(new URL('https://x/?utm_source=newsletter'), tab, t0, ATTRIBUTION_KEY, long);
    captureAttribution(ad, mem(), day(1), ATTRIBUTION_KEY, long);
    expect(captureAttribution(bare, tab, day(2), ATTRIBUTION_KEY, long)!.utm_campaign).toBe('nov');
  });
  it('replaces it after 90 days', () => {
    const tab = mem();
    captureAttribution(ad, tab, t0);
    expect(captureAttribution(bare, tab, day(90))!.utm_medium).toBe('fbclid');
  });
  it('replaces a touch that is not a Meta campaign', () => {
    for (const q of ['utm_source=ig', 'utm_source=newsletter&utm_campaign=nov']) {
      const tab = mem();
      captureAttribution(new URL(`https://x/?${q}`), tab, t0);
      expect(captureAttribution(bare, tab, day(1))!.utm_medium).toBe('fbclid');
    }
  });
  it('a later campaign replaces it', () => {
    const tab = mem();
    captureAttribution(ad, tab, t0);
    expect(captureAttribution(new URL('https://x/?utm_source=fb&utm_campaign=dec&fbclid=z'), tab, day(1))!.utm_campaign).toBe('dec');
  });
  it('after a cookie decline only the tab copy counts and localStorage stays empty', () => {
    const tab = mem();
    const local = mem();
    const long = { store: local, allowed: false };
    captureAttribution(ad, tab, t0, ATTRIBUTION_KEY, long);
    expect(captureAttribution(bare, tab, day(1), ATTRIBUTION_KEY, long)!.utm_campaign).toBe('nov');
    expect(captureAttribution(bare, mem(), day(1), ATTRIBUTION_KEY, long)!.utm_medium).toBe('fbclid');
    expect(local.m.size).toBe(0);
  });
});
