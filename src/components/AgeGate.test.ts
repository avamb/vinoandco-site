/** The 18+ window as rendered by Astro: it speaks the language of the page. */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
// @ts-expect-error jsdom ships no types and @types/jsdom is not installed
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import AgeGate from './AgeGate.astro';

async function render(lang: 'ru' | 'en' | 'he') {
  const container = await AstroContainer.create();
  const html = await container.renderToString(AgeGate, { props: { lang } });
  const doc: Document = new JSDOM(html).window.document;
  const dialog = doc.querySelector('[role="dialog"]')!;
  const text = (ids: string) => ids.split(' ').map((id) => doc.getElementById(id)?.textContent?.trim()).join(' | ');
  return {
    doc,
    dialog,
    lang: dialog.getAttribute('lang'),
    dir: dialog.getAttribute('dir'),
    name: text(dialog.getAttribute('aria-labelledby')!),
    description: text(dialog.getAttribute('aria-describedby') ?? ''),
    buttons: [...doc.querySelectorAll('button')].map((b) => b.textContent!.trim()),
    remember: doc.querySelector('.age-gate__remember-text')!.textContent,
    error: doc.querySelector('form')!.getAttribute('data-error'),
    all: dialog.textContent!.replace('Vino&Co', ''),
  };
}

describe('age gate window', () => {
  it.each([
    ['ru', 'ltr', 'Вам уже есть 18 лет?', '18+', ['Да, мне есть 18', 'Нет'], 'Запомнить меня', 'Этот сайт только для тех, кому уже есть 18 лет.'],
    ['en', 'ltr', 'Are you 18 or older?', '18+', ['Yes, I am 18 or older', 'No'], 'Remember me', 'You are not old enough to view this content'],
    ['he', 'rtl', 'הריני להצהיר שאני מעל גיל', '+18', ['מאשר', 'לא מאשר'], 'זכרו אותי', 'הכניסה לאתר מותרת מגיל 18 ומעלה בלבד.'],
  ] as const)('%s', async (lang, dir, question, age, buttons, remember, error) => {
    const g = await render(lang);
    expect([g.lang, g.dir]).toEqual([lang, dir]);
    expect(g.name).toBe(`Vino&Co | ${question}`);
    expect(g.description).toBe(age);
    expect(g.buttons).toEqual(buttons);
    expect([g.remember, g.error]).toEqual([remember, error]);
    expect(g.dialog.querySelectorAll('[lang], [dir]')).toHaveLength(0);
    const texts = g.all + g.error;
    if (lang === 'he') expect(texts).not.toMatch(/[A-Za-zА-Яа-я]/);
    else expect(texts).not.toMatch(/[֐-׿]/);
  });
});
