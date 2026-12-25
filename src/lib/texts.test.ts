// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import he from '../i18n/he.json';
import ru from '../i18n/ru.json';

describe('texts', () => {
  it('Hebrew and Russian strings are in their language', () => {
    for (const s of [he.cookie.label, he.notFound.text, he.notFound.link]) expect(s).toMatch(/^[\u0590-\u05ff\s!.]+$/);
    expect(ru.forms.sendMessage).toBe('Отправить сообщение');
  });
});

describe('look of the event lists and chips', () => {
  it('a card title is a second-level heading (h1 of the page, then the cards)', () => {
    expect(readFileSync('src/components/EventCard.astro', 'utf8')).toMatch(/<h2 class="vc-card__title">/);
  });
  it('the selected date is not dimmed, also when it is cancelled', () => {
    const style = document.createElement('style');
    style.textContent = readFileSync('src/styles/global.css', 'utf8').split('\n').filter((l) => l.startsWith('.vc-event__sessions')).join('\n');
    document.head.append(style);
    document.body.innerHTML = '<ul class="vc-event__sessions"><li class="is-cancelled"><a aria-current="true"></a></li><li class="is-cancelled"><a></a></li></ul>';
    const opacity = [...document.querySelectorAll('li')].map((li) => [li, li.firstElementChild!].map((el) => getComputedStyle(el).opacity || '1'));
    expect(opacity).toEqual([['1', '1'], ['1', '0.6']]);
  });
});
