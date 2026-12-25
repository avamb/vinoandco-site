// @vitest-environment jsdom
/** public/_site/js/age-gate.js: while the gate is open nothing behind it can be reached. */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';

const code = readFileSync('public/_site/js/age-gate.js', 'utf8');
const tick = () => new Promise((r) => setTimeout(r, 0));
const inert = (sel: string) => document.querySelector(sel)!.hasAttribute('inert');
const GATE = `<div data-age-gate><form data-age-gate-form data-error="no"><button type="submit" class="age-gate__submit--yes" value="1"></button><button type="submit" class="no" value="0"></button><div data-age-gate-errors></div></form></div>`;

/** Runs the script the way the page does: in <head>, before there is a <body>. */
async function load() {
  document.body.remove();
  new Function(code)();
  const body = document.createElement('body');
  body.innerHTML = `${GATE}<header><a href="/">x</a></header><main></main>`;
  document.documentElement.append(body);
  await tick();
}
async function press(sel: string) {
  const form = document.querySelector('form')!;
  form.dispatchEvent(new SubmitEvent('submit', { cancelable: true, submitter: document.querySelector<HTMLElement>(sel) }));
  await tick();
}

beforeEach(() => {
  document.cookie = 'age_gate=; path=/; max-age=0';
  document.documentElement.className = '';
  if (!document.body) document.documentElement.append(document.createElement('body'));
});

describe('age gate', () => {
  it('closes the page behind it at once, also what is added later, and opens it on "yes"', async () => {
    await load();
    expect([inert('header'), inert('main'), inert('[data-age-gate]')]).toEqual([true, true, false]);
    document.body.append(document.createElement('footer'));
    await tick();
    expect(inert('footer')).toBe(true);
    document.dispatchEvent(new Event('DOMContentLoaded'));
    expect(document.activeElement?.className).toBe('age-gate__submit--yes');
    await press('.no');
    expect(inert('main')).toBe(true);
    expect(document.querySelector('[data-age-gate-errors]')!.textContent).toBe('no');
    await press('.age-gate__submit--yes');
    expect(document.querySelector('[inert]')).toBeNull();
    expect(document.cookie).toContain('age_gate=1');
    document.body.append(document.createElement('aside'));
    await tick();
    expect(inert('aside')).toBe(false);
  });
  it('a visitor who already confirmed gets an open page', async () => {
    document.cookie = 'age_gate=1; path=/';
    await load();
    expect(document.querySelector('[inert]')).toBeNull();
  });
});
