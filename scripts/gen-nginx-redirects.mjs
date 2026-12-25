// Turns redirects.yaml into nginx `location` rules: dist/.nginx/redirects.conf,
// included by nginx/default.conf.template. Run by scripts/postbuild.mjs.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { removedPaths } from './removed-events.mjs';

/**
 * The target with the query of the request appended (utm_*, fbclid, gclid): `args` is an nginx
 * variable that holds it. The target itself comes from redirects.yaml, so the visitor only ever
 * adds to what stands after its "?".
 */
function withQuery(to, sep, args) {
  const [, path, hash] = /^([^#]*)(.*)$/.exec(to);
  return `"${path}${sep}${args}${hash}"`;
}

/** `return 301` that keeps the query string of the request. */
function redirect(to) {
  // Without a query of its own the target takes "?args" or nothing ($is_args); with one, "&args" only when there are any.
  if (!to.split('#')[0].includes('?')) return `return 301 ${withQuery(to, '$is_args', '$args')};`;
  return `if ($is_args) { return 301 ${withQuery(to, '&', '$args')}; } return 301 "${to}";`;
}

export function nginxRules(doc, goneEvents = []) {
  const lines = ['# Generated from redirects.yaml by scripts/gen-nginx-redirects.mjs — do not edit.'];
  const rule = (from, body) => {
    if (from.includes('*') && !from.endsWith('/*')) {
      const re = '^' + from.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$';
      lines.push(`location ~ ${re} { ${body} }`);
    } else if (from.endsWith('/*')) {
      lines.push(`location ^~ ${from.slice(0, -1)} { ${body} }`);
    } else {
      lines.push(`location = ${from} { ${body} }`);
      // WordPress answered the slash-less form with a 301 to the slashed one; keep it reachable.
      if (from.endsWith('/') && from !== '/') lines.push(`location = ${from.slice(0, -1)} { ${body} }`);
    }
  };
  for (const r of doc.redirects ?? []) rule(r.from, redirect(r.to));
  for (const r of doc.gone ?? []) rule(r.from, 'return 410;');
  for (const r of doc.events ?? []) {
    if (r.code === 301 && r.to) rule(r.from, redirect(r.to));
    if (r.code === 410) rule(r.from, 'return 410;');
  }
  // Old `?p=<WordPress product id>` links: 301 by table. The target gets the rest of the query without p.
  // $arg_p ignores case and reads the first p, so the pattern does the same; when it does not match, or a second p
  // is left, the rest is empty: a target that still carried p would redirect again.
  if (doc.query_p?.length) {
    lines.push(
      'set $vc_rest "";',
      'if ($args ~* "^p=[^&]*(?:&(?<vc_tail>.*))?$") { set $vc_rest $vc_tail; }',
      'if ($args ~* "^(?!p=)(?<vc_head>.*?)&p=[^&]*(?<vc_after>.*)$") { set $vc_rest $vc_head$vc_after; }',
      'if ($vc_rest ~* "(?:^|&)p=") { set $vc_rest ""; }',
      'set $vc_q ""; set $vc_and "";',
      'if ($vc_rest) { set $vc_q "?$vc_rest"; set $vc_and "&$vc_rest"; }',
    );
  }
  for (const r of doc.query_p ?? []) {
    const own = r.to.split('#')[0].includes('?');
    lines.push(`if ($arg_p = "${r.p}") { return 301 ${withQuery(r.to, '', own ? '$vc_and' : '$vc_q')}; }`);
  }
  // Events that left the platform feed: 410, never the 404 page.
  for (const p of goneEvents) lines.push(`location = ${p} { return 410; }`);
  return lines.join('\n') + '\n';
}

/** Addresses to answer 410: the removed events of the build snapshot, minus any address that is a built page. */
export function goneEventPaths(root, dist) {
  const file = process.env.EVENTS_SNAPSHOT;
  if (!file || !existsSync(file)) return [];
  const snapshot = JSON.parse(readFileSync(file, 'utf8'));
  const known = JSON.parse(readFileSync(join(root, 'src', 'data', 'event-slugs.json'), 'utf8'));
  return removedPaths(snapshot.removed_events, known).filter((p) => !existsSync(join(dist, p, 'index.html')));
}

export function writeNginxRedirects(root, dist) {
  const doc = parse(readFileSync(join(root, 'redirects.yaml'), 'utf8'));
  mkdirSync(join(dist, '.nginx'), { recursive: true });
  writeFileSync(join(dist, '.nginx', 'redirects.conf'), nginxRules(doc, goneEventPaths(root, dist)));
  return doc;
}
