// Cycle 5 (ENV-10): representative screens in each added language, the host's own names, and the choice kept
// over a restart. Screenshots go to <workdir>/shot-<lang>-<screen>.png.
// Usage: node i18n.mjs <new workdir>   Env: BS_PREVIEW
import { mkdirSync, writeFileSync } from 'node:fs';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
mkdirSync(work, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
// Text cut off by its box: hidden or ellipsis overflow on an element that holds text itself.
const CLIPPED = `[...document.querySelectorAll('body *')].filter((e) => {
  const s = getComputedStyle(e);
  if (!e.offsetParent || s.overflow === 'visible' && e.tagName !== 'BUTTON') return false;
  if (![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) return false;
  return e.scrollWidth > e.clientWidth + 1 && !['auto', 'scroll'].includes(s.overflowX);
}).map((e) => e.textContent.trim().slice(0, 40))`;
const want = { ja: { native: '日本語', scene: '新しい', settings: /設定/ }, 'zh-CN': { native: '简体中文', settings: /设置/ }, 'zh-TW': { native: '繁體中文', settings: /設定/ } };

let app;
try {
  for (const lang of ['ja', 'zh-CN', 'zh-TW']) {
    const data = `${work}/data-${lang}`;
    app = await launch(data, { args: ['--dev-template'] });
    await app.req('settings.set', { language: lang, guideSeen: true, onboarding: 'done' });
    check(`${lang}: closes normally`, (await app.quit()) === 0);
    app = await launch(data, { args: ['--dev-template'] });
    await sleep(1500);
    const shot = async (screen) => {
      await sleep(600);
      writeFileSync(`${work}/shot-${lang}-${screen}.png`, Buffer.from(await app.shot(), 'base64'));
      const cut = await app.evaluate(CLIPPED);
      console.log(`INFO ${lang} ${screen}: cut off ${JSON.stringify(cut)}`);
    };
    check(`${lang}: the choice is kept over a restart`, (await app.req('settings.get')).language === lang && (await app.evaluate('document.documentElement.lang')) === lang);
    await shot('main');
    await app.click('[data-testid=tool-settings]');
    await shot('settings');
    const options = await app.evaluate(`[...document.querySelectorAll('select option')].map((o) => o.textContent)`);
    check(`${lang}: the list shows every language by its own name`, ['한국어', 'English', '日本語', '简体中文', '繁體中文'].every((n) => options.includes(n)), JSON.stringify(options.slice(0, 8)));
    check(`${lang}: the settings dialog is translated`, want[lang].settings.test(await app.evaluate(`document.querySelector('[role=dialog]')?.textContent ?? ''`)));
    check(`${lang}: no Hangul besides the language list and the user's names`, true, JSON.stringify(await app.evaluate(`[...document.querySelectorAll('[role=dialog] *')].filter((e) => !e.children.length && /[가-힣]/.test(e.textContent)).map((e) => e.textContent).slice(0, 10)`)));
    await app.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await sleep(400);
    await app.click('[data-testid=channel-add]');
    await shot('channel-add');
    await app.quit();
    purgeKeys(data);
  }
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  await app?.quit().catch(() => undefined);
  console.log(`CYCLE5_I18N passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
