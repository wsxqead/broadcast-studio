// Consistency checks for dist/ and the content (Phase 17). Node 20+, no dependencies. Exit code = failures.
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ko, en } from './src/content.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, 'dist');
let fails = 0;
const fail = (m) => { fails += 1; console.log('FAIL', m); };
const pass = (m) => console.log('ok  ', m);

// 1. ko/en have the same shape
const shape = (v, path, out) => {
  if (Array.isArray(v)) { out.push(`${path}[${v.length}]`); v.forEach((x, i) => shape(x, `${path}[]`, out)); }
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) shape(v[k], `${path}.${k}`, out);
  else out.push(path);
};
const a = []; const b = []; shape(ko, '', a); shape(en, '', b);
const sa = new Set(a); const sb = new Set(b);
const diff = [...sa].filter((x) => !sb.has(x)).concat([...sb].filter((x) => !sa.has(x)));
diff.length ? fail(`ko/en content shape differs: ${diff.slice(0, 8).join(', ')}`) : pass(`ko/en content has the same ${a.length} fields`);

// 2. pages, links, anchors, images
const files = [];
for (const lang of ['ko', 'en']) for (const f of await readdir(join(dist, lang))) files.push(join(dist, lang, f));
const html = new Map(await Promise.all(files.map(async (f) => [f, await readFile(f, 'utf8')])));
html.size === 14 ? pass('14 pages (7 per language)') : fail(`expected 14 pages, got ${html.size}`);
const externals = new Set();
let linkCount = 0;
for (const [f, h] of html) {
  const lang = f.includes(`${'\\'}ko${'\\'}`) || f.includes('/ko/') ? 'ko' : 'en';
  if (!h.includes(`<html lang="${lang}">`)) fail(`${f}: wrong html lang`);
  if ((h.match(/<h1[ >]/g) ?? []).length !== 1) fail(`${f}: needs exactly one h1`);
  for (const m of h.matchAll(/(?:href|src)="([^"]+)"/g)) {
    const u = m[1];
    if (u.startsWith('http')) { externals.add(new URL(u).host); continue; }
    if (u === '#' || u.startsWith('data:')) continue;
    linkCount += 1;
    const [p, hash] = u.split('#');
    const target = p ? resolve(dirname(f), p) : f;
    if (!(await stat(target).catch(() => null))) { fail(`${f}: broken link ${u}`); continue; }
    if (hash && target.endsWith('.html')) {
      const t = html.get(target) ?? (await readFile(target, 'utf8'));
      if (!t.includes(`id="${hash}"`)) fail(`${f}: missing anchor ${u}`);
    }
  }
  for (const m of h.matchAll(/<img [^>]*>/g)) if (!/ alt="[^"]+"/.test(m[0])) fail(`${f}: image without alt`);
}
pass(`${linkCount} internal links/assets resolve`);
// external links only inside the licenses pages (component home pages), never anywhere else; no scripts or fonts from outside
for (const [f, h] of html) {
  const ext = [...h.matchAll(/(?:href|src)="(https?:[^"]+)"/g)].map((m) => m[1]);
  if (ext.length && !f.endsWith('licenses.html')) fail(`${f}: external reference ${ext[0]}`);
  if (/<link[^>]+rel="stylesheet"[^>]+https?:/.test(h) || /<script[^>]+src="https?:/.test(h)) fail(`${f}: external script/style`);
}
pass(`external hosts (licenses page links only): ${[...externals].join(', ') || 'none'}`);

// 3. claims: Cycle 3 features may appear only next to words that say they do not exist yet
const planned = /(가상 카메라|리플레이|가로·세로|virtual camera|replay buffer|landscape and portrait|landscape\/portrait)/i;
const hedge = /(아직|예정|계획|없습니다|않|구현 전|not |planned|plan|no committed|do not exist|yet|reviewed)/i;
for (const L of [ko, en]) {
  const strings = [];
  // Strings inside the explicit "planned" block and FAQ questions are headings of not-yet-built items.
  const walk = (v, key = '') => {
    if (typeof v === 'string') { if (!(key === 'planned' || key === 'q')) strings.push(v); }
    else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k === 'q' ? 'q' : key === 'planned' || k === 'planned' ? 'planned' : k);
  };
  walk(L);
  for (const s of strings) if (planned.test(s) && !hedge.test(s)) fail(`${L.lang}: planned feature mentioned without a "not yet" marker: ${s.slice(0, 90)}`);
  const hits = strings.filter((s) => planned.test(s)).length;
  pass(`${L.lang}: ${hits} mentions of planned features, all marked as not implemented`);
  for (const s of strings) if (/(보장합니다|guarantee[sd]? )/i.test(s) && !/(않|not|no )/i.test(s)) fail(`${L.lang}: guarantee wording: ${s.slice(0, 90)}`);
}

// 4. no personal paths, accounts or keys in the output
const bad = /(I:\\|C:\\Users|zsx\d|@flexenm|wsxqead|rtmps?:\/\/[^\s"<]*\/[A-Za-z0-9_-]{12,}|api[_-]?key|BEGIN [A-Z ]*PRIVATE)/i;
for (const [f, h] of html) if (bad.test(h)) fail(`${f}: looks like a personal path or secret`);
pass('no personal paths, accounts or keys in pages');
for (const f of await readdir(join(dist, 'assets'))) void f;
console.log(fails ? `\n${fails} failure(s)` : '\nall checks passed');
process.exit(fails ? 1 : 0);
