// Static site generator for the Onframe product website (Phase 17). Node 20+, no dependencies.
// Input : src/content.mjs (ko/en text), src/styles.css, src/site.js, src/assets, src/releases.json,
//         site.config.json, ../desktop/product.json (version), ../../licenses/third-party.json
// Output: dist/ (index.html redirect, ko/*.html, en/*.html, assets/). All links are relative, so the
//         folder works from file://, from a sub-path, or from any static host. No external requests.
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ko, en } from './src/content.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'dist');
const json = async (p) => JSON.parse(await readFile(join(here, p), 'utf8'));
const product = await json('../desktop/product.json');
const config = await json('site.config.json');
const { releases } = await json('src/releases.json');
const licenses = await json('../../licenses/third-party.json');
const VERSION = product.version;
const LANGS = { ko, en };
const PAGES = ['index', 'features', 'download', 'guide', 'faq', 'changelog', 'licenses'];
const NAVKEY = { index: 'home', features: 'features', download: 'download', guide: 'guide', faq: 'faq', changelog: 'changelog', licenses: 'licenses' };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fill = (s, vars = {}) => s.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : `{${k}}`));

// Brand mark: same geometry as apps/desktop/ui/src/brand/BrandMark.tsx (OF monogram, single colour).
const MARK = (size = 28, id = 'of') =>
  `<svg width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true" focusable="false"><defs><mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64"><rect width="64" height="64" fill="#fff"/><path d="M26 10.5h46v16H26z" fill="#000"/></mask></defs><circle cx="32" cy="32" r="25" fill="none" stroke="currentColor" stroke-width="10" mask="url(#${id})"/><path d="M22 14h42v9H31v9h19v9H31v11h-9z" fill="currentColor"/></svg>`;

const ICONS = {
  multi: 'M4 6h10M4 12h16M4 18h10M17 4l3 2-3 2M17 16l3 2-3 2',
  key: 'M14.5 9.5a4 4 0 1 0-3.4 3.96L11 15l-2 .5-.5 2-2 .5v-2.2l5.5-5.5',
  dock: 'M4 5.5h16v13H4zM4 10h16M10 10v8.5',
  rec: 'M12 7.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM3.5 12a8.5 8.5 0 1 1 17 0 8.5 8.5 0 0 1-17 0z',
  wand: 'M5 19l9-9M13 5l1 2 2 1-2 1-1 2-1-2-2-1 2-1zM18 12l.7 1.3L20 14l-1.3.7L18 16l-.7-1.3L16 14l1.3-.7z',
  globe: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM3.5 12h17M12 3.5c2.5 2.4 3.5 5.2 3.5 8.5s-1 6.1-3.5 8.5c-2.5-2.4-3.5-5.2-3.5-8.5s1-6.1 3.5-8.5z',
};
const icon = (k) => `<span class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[k]}"/></svg></span>`;

const href = (lang, page) => `${page === 'index' ? 'index' : page}.html`;
const shot = (file, alt, cap, lang) =>
  `<figure class="shot"><div class="frame"><img src="../assets/shots/${file}" alt="${esc(alt)}" width="1456" height="939"></div><figcaption>${esc(cap)}</figcaption></figure>`;
const list = (items, cls = '') => `<ul${cls ? ` class="${cls}"` : ''}>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`;
const table = (cols, rows) =>
  `<div class="table-wrap" role="region" tabindex="0"><table><thead><tr>${cols.map((c) => `<th scope="col">${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c, i) => (i === 0 ? `<th scope="row" style="text-transform:none;letter-spacing:0;font-size:inherit;color:inherit;background:none">${c}</th>` : `<td>${c}</td>`)).join('')}</tr>`)
    .join('')}</tbody></table></div>`;

function layout(L, page, body, { title, desc }) {
  const other = L.lang === 'ko' ? 'en' : 'ko';
  const nav = ['index', 'features', 'download', 'guide', 'faq', 'changelog']
    .map((p) => `<a href="${href(L.lang, p)}"${p === page ? ' aria-current="page"' : ''}>${esc(L.nav[NAVKEY[p]])}</a>`)
    .join('');
  const foot1 = ['features', 'download', 'guide'].map((p) => `<a href="${href(L.lang, p)}">${esc(L.nav[NAVKEY[p]])}</a>`).join('');
  const foot2 = ['faq', 'changelog', 'licenses'].map((p) => `<a href="${href(L.lang, p)}">${esc(L.nav[NAVKEY[p]])}</a>`).join('');
  return `<!doctype html>
<html lang="${L.htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta name="color-scheme" content="dark light">
<link rel="icon" type="image/svg+xml" href="../assets/favicon.svg">
<link rel="alternate" hreflang="${other}" href="../${other}/${href(other, page)}">
<link rel="stylesheet" href="../assets/styles.css">
<script>try{var t=localStorage.getItem('of-theme');if(t==='light'||t==='dark')document.documentElement.setAttribute('data-theme',t)}catch(e){}</script>
</head>
<body>
<a class="skip" href="#main">${esc(L.ui.skip)}</a>
<header class="site-header">
  <div class="wrap">
    <a class="brand" href="${href(L.lang, 'index')}" aria-label="${esc(L.nameEn)}">${MARK(28, 'of-h')}<span>${esc(L.nameEn)}${L.lang === 'ko' ? ` <small>${esc(L.name)}</small>` : ''}</span></a>
    <nav class="nav" id="site-nav" aria-label="${esc(L.nav.home)}" data-open="false">${nav}</nav>
    <div class="tools">
      <a class="chip-btn" href="../${other}/${href(other, page)}" hreflang="${other}" lang="${other}" aria-label="${esc(L.ui.langLabel)}">${esc(L.ui.lang)}</a>
      <button class="chip-btn" type="button" data-theme-toggle aria-label="${esc(L.ui.theme)}" title="${esc(L.ui.theme)}">◐</button>
      <button class="chip-btn menu-btn" type="button" data-menu-toggle aria-controls="site-nav" aria-expanded="false">${esc(L.ui.menu)}</button>
    </div>
  </div>
</header>
<main id="main">
${body}
</main>
<footer class="site-footer">
  <div class="wrap">
    <div class="foot-grid">
      <div><div class="brand" style="margin-bottom:10px">${MARK(24, 'of-f')}<span>${esc(L.nameEn)}</span></div><p>${esc(L.footer.about)}</p><p>${esc(fill(L.footer.status, { v: VERSION }))}</p></div>
      <div><h4>${esc(L.footer.product)}</h4>${foot1}</div>
      <div><h4>${esc(L.footer.info)}</h4>${foot2}</div>
    </div>
    <p class="fine">${esc(L.footer.fine)}</p>
  </div>
</footer>
<script src="../assets/site.js" defer></script>
</body>
</html>
`;
}

const pageHead = (h1, lead, extra = '') => `<div class="page-head"><div class="wrap"><h1>${esc(h1)}</h1><p>${esc(lead)}</p>${extra}</div></div>`;

function home(L) {
  const H = L.home;
  const cards = H.highlights.map((h) => `<div class="card">${icon(h.i)}<h3>${esc(h.t)}</h3><p>${esc(h.d)}</p></div>`).join('');
  const rows = H.showcase
    .map((s, idx) => {
      const imgs = shot(s.img, s.alt, s.cap, L.lang) + (s.img2 ? shot(s.img2, s.alt2, s.cap2, L.lang) : '');
      const link = s.more[0] === 'features' ? `${href(L.lang, 'features')}#${s.more[1]}` : href(L.lang, s.more[0]);
      return `<section id="${s.id}"${idx % 2 === 0 ? ' class="alt"' : ''}><div class="wrap"><div class="split${idx % 2 ? ' flip' : ''}"><div class="copy"><div class="kicker">${esc(s.kicker)}</div><h2>${esc(s.t)}</h2>${list(s.bullets)}<p><a href="${link}">${esc(L.ui.more)} →</a></p></div><div class="${s.img2 ? 'shots2' : ''}" style="${s.img2 ? 'grid-template-columns:1fr' : ''}">${imgs}</div></div></div></section>`;
    })
    .join('');
  return `<div class="hero"><div class="wrap hero-grid">
  <div><div class="eyebrow">${esc(H.eyebrow)}</div><h1>${H.h1}</h1><p class="lead">${esc(H.lead)}</p>
  <div class="btn-row"><a class="btn primary" href="${href(L.lang, 'download')}">${esc(H.cta1)}</a><a class="btn" href="${href(L.lang, 'features')}">${esc(H.cta2)}</a></div>
  <p class="status-note"><span class="dot" aria-hidden="true"></span><span>${esc(fill(H.note, { v: VERSION }))}</span></p></div>
  ${shot('main-dark.png', H.shotAlt, H.shotCap, L.lang)}
</div></div>
<section><div class="wrap"><div class="sec-head"><h2>${esc(H.highlightsTitle)}</h2></div><div class="grid">${cards}</div></div></section>
${rows}
<section><div class="wrap"><div class="sec-head"><h2>${esc(H.truthTitle)}</h2><p>${esc(H.truthLead)}</p></div>
<div class="truth"><div class="card have"><span class="tag ok">✓ ${esc(H.have.tag)}</span><h3>${esc(H.have.t)}</h3>${list(H.have.items, 'checks')}</div>
<div class="card todo"><span class="tag warn">! ${esc(H.todo.tag)}</span><h3>${esc(H.todo.t)}</h3>${list(H.todo.items, 'checks todo')}</div></div></div></section>
<section class="alt cta"><div class="wrap"><h2>${esc(H.ctaTitle)}</h2><p class="lead" style="margin-inline:auto">${esc(H.ctaText)}</p><div class="btn-row"><a class="btn primary" href="${href(L.lang, 'download')}">${esc(H.ctaBtn)}</a></div></div></section>`;
}

function features(L) {
  const F = L.features;
  const toc = `<div class="toc">${F.groups.map((g) => `<a href="#${g.id}">${esc(g.t)}</a>`).join('')}<a href="#planned">${esc(F.plannedTitle)}</a></div>`;
  const groups = F.groups
    .map((g, idx) => {
      const items = g.items.map((i) => `<div class="card"><h3 style="margin-top:0">${esc(i.t)}</h3><p>${esc(i.d)}</p></div>`).join('');
      const plat = g.platforms ? `<h3 style="margin-top:34px">${esc(g.platformsTitle)}</h3><p class="meta">${esc(g.platformsNote)}</p>${table(g.platformCols, g.platforms)}` : '';
      const note = g.note ? `<p class="meta" style="margin-top:14px">${esc(g.note)}</p>` : '';
      const img = g.img ? `<div style="margin-top:30px;max-width:900px">${shot(g.img, g.alt, g.cap, L.lang)}</div>` : '';
      return `<section id="${g.id}"${idx % 2 === 0 ? ' class="alt"' : ''}><div class="wrap"><div class="sec-head"><h2>${esc(g.t)}</h2><p>${esc(g.intro)}</p></div><div class="grid">${items}</div>${plat}${note}${img}</div></section>`;
    })
    .join('');
  const planned = `<section id="planned" class="alt"><div class="wrap"><div class="sec-head"><span class="tag warn">! ${esc(L.home.todo.tag)}</span><h2 style="margin-top:12px">${esc(F.plannedTitle)}</h2><p>${esc(F.plannedLead)}</p></div><div class="grid two">${F.planned
    .map((p) => `<div class="card"><h3 style="margin-top:0">${esc(p.t)}</h3><p>${esc(p.d)}</p></div>`)
    .join('')}</div></div></section>`;
  return pageHead(F.h1, F.lead, toc) + groups + planned;
}

function download(L) {
  const D = L.download;
  const latest = releases[0];
  const hasUrl = !!config.downloadUrl && !!latest;
  const fmtSize = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`);
  const vars = { v: latest ? latest.version : VERSION, date: latest ? latest.date : D.pending, file: latest ? `${fmtSize(latest.sizeBytes)} · ${latest.sha256}` : D.pending };
  const info = D.info.map(([k, v]) => [esc(k), esc(fill(v, vars))]);
  const status = hasUrl
    ? `<a class="btn primary" href="${esc(config.downloadUrl)}">${esc(D.btn)} ${esc(latest.version)}</a>`
    : `<div class="notice" role="note"><strong>${esc(D.notReleased)}</strong>${esc(D.notReleasedBody)}</div><a class="btn primary" href="#" aria-disabled="true" tabindex="-1">${esc(D.btnDisabled)}</a>`;
  const tag = (cls, txt) => `<span class="tag ${cls}">${esc(txt)}</span>`;
  const verified = D.verified.map(([k, v]) => [esc(k), `${esc(v)}`]);
  const est = D.est.map(([k, v]) => [esc(k), esc(v)]);
  return `${pageHead(D.h1, D.lead)}
<section><div class="wrap"><div class="sec-head"><h2>${esc(D.statusTitle)}</h2></div>${status}<div style="margin-top:28px">${table(D.infoCols, info)}</div></div></section>
<section class="alt" id="requirements"><div class="wrap"><div class="sec-head"><h2>${esc(D.reqTitle)}</h2><p>${esc(D.reqLead)}</p></div>
<div class="grid two">
<div class="card">${tag('ok', '✓ ' + D.verifiedTag)}<h3>${esc(D.verifiedTitle)}</h3><p class="meta">${esc(D.verifiedNote)}</p>${table(['', ''], verified).replace(/<thead>.*?<\/thead>/, '')}</div>
<div class="card">${tag('warn', '≈ ' + D.estTag)}<h3>${esc(D.estTitle)}</h3><p class="meta">${esc(D.estNote)}</p>${table(['', ''], est).replace(/<thead>.*?<\/thead>/, '')}</div>
</div>
<div class="card" style="margin-top:18px">${tag('ok', '✓ ' + D.verifiedTag)}<h3>${esc(D.mustTitle)}</h3>${list(D.must)}</div>
</div></section>
<section><div class="wrap"><div class="notice"><strong>${esc(D.noticeTitle)}</strong>${list(D.notice)}</div></div></section>`;
}

function steps(items) {
  return `<ol class="steps">${items.map((s) => `<li><h3>${esc(s.t)}</h3><p>${esc(s.d)}</p></li>`).join('')}</ol>`;
}
function guide(L) {
  const G = L.guide;
  const toc = `<div class="toc">${G.toc.map(([id, t]) => `<a href="#${id}">${esc(t)}</a>`).join('')}</div>`;
  const sec = (id, title, items, alt) => `<section id="${id}"${alt ? ' class="alt"' : ''}><div class="wrap"><div class="sec-head"><h2>${esc(title)}</h2></div>${steps(items)}</div></section>`;
  return pageHead(G.h1, G.lead, toc) + sec('install', G.installTitle, G.install, false) + sec('setup', G.setupTitle, G.setup, true) + sec('usage', G.usageTitle, G.usage, false);
}
function faq(L) {
  const Q = L.faq;
  return `${pageHead(Q.h1, Q.lead)}<section><div class="wrap" style="max-width:860px">${Q.items.map((i) => `<details><summary>${esc(i.q)}</summary><p>${esc(i.a)}</p></details>`).join('')}</div></section>`;
}
function changelog(L) {
  const C = L.changelog;
  const rel = releases.length
    ? `<div class="timeline">${releases.map((r) => `<div class="item"><h3>${esc(r.version)}</h3><div class="meta">${esc(r.date)}</div><ul>${(r.notes?.[L.lang] ?? []).map((n) => `<li>${esc(n)}</li>`).join('')}</ul></div>`).join('')}</div>`
    : `<p class="meta">${esc(C.noReleases)}</p>`;
  return `${pageHead(C.h1, C.lead)}
<section><div class="wrap"><div class="card"><span class="tag info">${esc(L.ui.dev)}</span><h3>${esc(C.currentTitle)}</h3><p class="mono" style="font-size:1.2rem;color:var(--text)">${esc(VERSION)}</p><p>${esc(fill(C.current, { v: VERSION }))}</p></div></div></section>
<section class="alt"><div class="wrap"><div class="sec-head"><h2>${esc(C.releasesTitle)}</h2></div>${rel}</div></section>
<section><div class="wrap"><div class="sec-head"><h2>${esc(C.devTitle)}</h2><p>${esc(C.devLead)}</p></div><div class="timeline">${C.dev.map((d) => `<div class="item"><h3>${esc(d.t)}</h3>${list(d.d)}</div>`).join('')}</div></div></section>`;
}
function licensesPage(L) {
  const P = L.licenses;
  const rows = licenses.components
    .filter((c) => c.id !== 'app')
    .map((c) => {
      const name = c.url ? `<a href="${esc(c.url)}" rel="noopener noreferrer">${esc(c.name)}</a>` : esc(c.name);
      const st = c.status === 'file-verified' ? `<span class="tag ok">${esc(P.verified)}</span>` : `<span class="tag warn">${esc(P.unverified)}</span>`;
      return [name, esc(c.version || '—'), esc(c.spdx), st];
    });
  return `${pageHead(P.h1, P.lead)}
<section><div class="wrap" style="max-width:900px"><div class="card"><h3 style="margin-top:0">${esc(P.ownTitle)}</h3><p>${esc(P.own)}</p></div><div class="card" style="margin-top:16px"><h3 style="margin-top:0">${esc(P.indepTitle)}</h3><p>${esc(P.indep)}</p></div></div></section>
<section class="alt"><div class="wrap"><div class="sec-head"><h2>${esc(P.compTitle)}</h2><p>${esc(P.compLead)}</p></div>${table(P.cols, rows)}<p class="meta" style="margin-top:18px">${esc(P.trademark)}</p></div></section>`;
}

const BUILD = { index: home, features, download, guide, faq, changelog, licenses: licensesPage };

await rm(out, { recursive: true, force: true });
await mkdir(join(out, 'assets'), { recursive: true });
await cp(join(here, 'src/assets'), join(out, 'assets'), { recursive: true });
await cp(join(here, 'src/styles.css'), join(out, 'assets/styles.css'));
await cp(join(here, 'src/site.js'), join(out, 'assets/site.js'));
for (const lang of Object.keys(LANGS)) {
  const L = LANGS[lang];
  await mkdir(join(out, lang), { recursive: true });
  for (const page of PAGES) {
    const body = BUILD[page](L);
    const title = page === 'index' ? L.title : `${L.nav[NAVKEY[page]]} — ${L.nameEn}`;
    await writeFile(join(out, lang, `${page}.html`), layout(L, page, body, { title, desc: L.desc }));
  }
}
// Root: pick the language from the browser (no network, no storage); both links work without JavaScript.
await writeFile(
  join(out, 'index.html'),
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Onframe</title><link rel="icon" type="image/svg+xml" href="assets/favicon.svg">
<script>var l=(navigator.language||'en').toLowerCase().indexOf('ko')===0?'ko':'en';location.replace(l+'/index.html')</script>
<style>body{font-family:system-ui,'Malgun Gothic',sans-serif;background:#0b0e13;color:#e8ecf3;display:grid;place-items:center;min-height:100vh;margin:0}a{color:#8fa2ff;font-size:1.3rem;margin:0 14px}</style></head>
<body><p><a href="ko/index.html">한국어</a> <a href="en/index.html">English</a></p></body></html>
`,
);
console.log(`built dist/ — ${PAGES.length * 2} pages, version ${VERSION}, releases: ${releases.length}, downloadUrl: ${config.downloadUrl ? 'set' : 'empty (button disabled)'}`);
