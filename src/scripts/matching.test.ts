// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const COOKIE = 'vc_consent';
function consent(granted: boolean) {
  const c = { granted, version: '2026-11-06', at: 'x' };
  document.cookie = `${COOKIE}=${encodeURIComponent(JSON.stringify(c))}; path=/`;
}

async function load() {
  vi.resetModules();
  return import('./matching.ts');
}

beforeEach(() => {
  document.cookie = `${COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  document.head.innerHTML = '';
  document.body.dataset.metaPixelId = 'PX1';
  delete document.body.dataset.ga4Id;
  delete (window as any).fbq;
  delete (window as any)._fbq;
});

describe('normalizeMatch', () => {
  it('normalizes and drops empty values', async () => {
    const { normalizeMatch } = await load();
    expect(normalizeMatch({ email: '  Ann@Mail.COM ', phone: '+00972 (50) 123-45', fullName: '  Ann  Lee Smith ' })).toEqual({
      em: 'ann@mail.com', ph: '9725012345', fn: 'ann', ln: 'lee smith',
    });
    expect(normalizeMatch({ email: ' ', phone: '+', fullName: '' })).toEqual({});
    const ph = (phone: string) => normalizeMatch({ phone }).ph;
    expect(ph('050-123-4567')).toBe('972501234567');
    expect(ph('+972 50 123 4567')).toBe('972501234567');
    expect(ph('00 44 20 7946 0958')).toBe('442079460958');
    expect(ph('972501234567')).toBe('972501234567');
    expect(ph('+1 (415) 555-2671')).toBe('14155552671');
    expect(ph('12')).toBeUndefined();
    expect(ph('')).toBeUndefined();
    expect(normalizeMatch({ fullName: 'Madonna' })).toEqual({ fn: 'madonna' });
    expect(normalizeMatch({ firstName: ' A ', lastName: 'B' })).toEqual({ fn: 'a', ln: 'b' });
  });
});

describe('setAdvancedMatching', () => {
  it('repeats init with the same pixel id', async () => {
    consent(true);
    const { setAdvancedMatching } = await load();
    const spy = vi.fn();
    (window as any).fbq = spy;
    setAdvancedMatching({ email: 'A@b.c', phone: '050 123 4567', fullName: 'X Y' });
    expect(spy).toHaveBeenCalledWith('init', 'PX1', { em: 'a@b.c', ph: '972501234567', fn: 'x', ln: 'y' });
  });

  it('does nothing after a decline or with nothing to send', async () => {
    const { setAdvancedMatching } = await load();
    const spy = vi.fn();
    (window as any).fbq = spy;
    consent(false);
    setAdvancedMatching({ email: 'a@b.c' });
    expect(spy).not.toHaveBeenCalled();
    consent(true);
    setAdvancedMatching({ email: ' ' });
    expect(spy).not.toHaveBeenCalled();
  });
});
