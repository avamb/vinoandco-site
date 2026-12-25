import { describe, expect, it } from 'vitest';
import { nginxRules } from '../../scripts/gen-nginx-redirects.mjs';

const conf: string = nginxRules({
  redirects: [
    { from: '/cart/', to: '/upcoming-events/' },
    { from: '/a/', to: '/b/?session=1' },
    { from: '/c/', to: '/d/#part' },
    { from: '/e/', to: '/f/?x=1#part' },
  ],
  gone: [{ from: '/xmlrpc.php' }],
  events: [{ from: '/event/x-2/', code: 301, to: '/event/x/' }],
  query_p: [{ p: 660, to: '/event/y/' }, { p: 3583, to: '/event/z/?session=1' }],
});

/** What nginx puts in $vc_rest: the generated patterns run in their order. */
function rest(args: string): string {
  const rules = [...conf.matchAll(/^if \(\$args ~\* "(.+)"\) \{ set \$vc_rest (.+); \}$/gm)];
  expect(rules).toHaveLength(2);
  let out = '';
  for (const [, re, value] of rules) {
    const m = new RegExp(re!, 'i').exec(args);
    if (m) out = value!.replace(/\$(\w+)/g, (_x, name: string) => m.groups?.[name] ?? '');
  }
  const again = /^if \(\$vc_rest ~\* "(.+)"\) \{ set \$vc_rest ""; \}$/m.exec(conf)!;
  return new RegExp(again[1]!, 'i').test(out) ? '' : out;
}

describe('nginx redirects keep the query string', () => {
  it('after a plain target, a target with a query and before a fragment', () => {
    expect(conf).toContain('location = /cart/ { return 301 "/upcoming-events/$is_args$args"; }');
    expect(conf).toContain('location = /cart { return 301 "/upcoming-events/$is_args$args"; }');
    expect(conf).toContain('location = /event/x-2/ { return 301 "/event/x/$is_args$args"; }');
    expect(conf).toContain('location = /a/ { if ($is_args) { return 301 "/b/?session=1&$args"; } return 301 "/b/?session=1"; }');
    expect(conf).toContain('location = /c/ { return 301 "/d/$is_args$args#part"; }');
    expect(conf).toContain('location = /e/ { if ($is_args) { return 301 "/f/?x=1&$args#part"; } return 301 "/f/?x=1#part"; }');
    expect(conf).toContain('location = /xmlrpc.php { return 410; }');
  });
  it('?p= rules carry everything but p', () => {
    expect(conf).toContain('if ($arg_p = "660") { return 301 "/event/y/$vc_q"; }');
    expect(conf).toContain('if ($arg_p = "3583") { return 301 "/event/z/?session=1$vc_and"; }');
  });
  it.each([
    ['p=660', ''],
    ['p=660&utm_source=ig&x=2', 'utm_source=ig&x=2'],
    ['utm_source=ig&p=660&x=2', 'utm_source=ig&x=2'],
    ['utm_source=ig&p=660', 'utm_source=ig'],
    ['P=660&fbclid=1', 'fbclid=1'], // $arg_p ignores case: a kept P would redirect for ever
    ['fbclid=1&P=660', 'fbclid=1'],
    ['p=660&p=662&u=1', ''],
    ['xp=1&p=660', 'xp=1'],
  ])('%s -> %s', (args, expected) => {
    expect(rest(args)).toBe(expected);
  });
});
