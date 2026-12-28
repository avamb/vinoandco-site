/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { CONSENT_EVENT } from './consent.ts';

/** What fbevents.js does when it arrives: drains the queue once, then answers through callMethod. */
function pixelScriptLoads(): unknown[][] {
  const handled: unknown[][] = [];
  const fbq = window.fbq!;
  handled.push(...(fbq.queue!.splice(0) as unknown[][]));
  fbq.callMethod = (...args) => void handled.push(args);
  return handled;
}

describe('Meta Pixel loader', () => {
  beforeEach(async () => {
    vi.resetModules();
    delete window.fbq;
    delete window._fbq;
    document.head.innerHTML = '';
    localStorage.clear();
    document.body.dataset.metaPixelId = '123';
    await import('./tracking.ts');
  });

  it('keeps early calls in the queue until the script loads', () => {
    expect(pixelScriptLoads()).toEqual([['init', '123'], ['track', 'PageView']]);
  });

  it('delivers events fired after the script has loaded', () => {
    const handled = pixelScriptLoads();
    window.fbq!('track', 'AddToCart', { value: 1 });
    expect(handled).toContainEqual(['track', 'AddToCart', { value: 1 }]);
    expect(window.fbq!.queue).toEqual([]);
  });

  it('a decline on the page reaches the loaded pixel', () => {
    const handled = pixelScriptLoads();
    window.dispatchEvent(new CustomEvent(CONSENT_EVENT, { detail: { granted: false } }));
    expect(handled).toContainEqual(['consent', 'revoke']);
  });

  it('the page policy lets the pixel send long events through its form and frame', () => {
    const csp = /set \$vc_csp "([^"]+)"/.exec(readFileSync('nginx/default.conf.template', 'utf8'))![1];
    for (const name of ['frame-src', 'form-action']) {
      expect(csp.split(';').find((d) => d.trim().startsWith(name))).toContain('https://www.facebook.com');
    }
  });
});
