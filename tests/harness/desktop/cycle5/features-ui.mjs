// Cycle 5: the new controls are really on screen and work (SCN-07/08 buttons, HK-03 choice, OUT-03 limits,
// OUT-04 panel, VCR-01 untouched). Only our own page is driven; nothing is sent anywhere.
// Usage: node features-ui.mjs <new workdir>   Env: BS_PREVIEW
import { mkdirSync } from 'node:fs';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
mkdirSync(work, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

let app;
try {
  app = await launch(data);
  const q = (s) => `document.querySelector(${JSON.stringify(s)})`;
  const has = (s) => app.evaluate(`!!${q(s)}`);
  const text = (s) => app.evaluate(`${q(s)}?.textContent ?? ''`);
  const until = async (f, ms = 8000) => {
    for (let t = 0; t < ms; t += 200) {
      if (await f()) return true;
      await sleep(200);
    }
    return false;
  };
  const choose = (s, value) => app.evaluate(`(() => { const e = ${q(s)}; Object.getOwnPropertyDescriptor((e.tagName === 'SELECT' ? HTMLSelectElement : HTMLInputElement).prototype, 'value').set.call(e, ${JSON.stringify(value)});
    e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); })()`);
  const press = (label) => app.evaluate(`(() => { const b = [...document.querySelectorAll('[role=dialog] button, [role=dialog] [role=tab]')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)})); b?.click(); return !!b; })()`);

  await app.req('config.create', { kind: 'sceneCollection' });
  await app.req('config.create', { kind: 'streamPreset' }); // a released build starts with no channel
  // The settings dialog, from the profile switcher's "manage" entry.
  const opened = await app.evaluate(`(async () => {
    for (const b of document.querySelectorAll('.topbar button')) {
      b.click(); await new Promise((r) => setTimeout(r, 150));
      const item = [...document.querySelectorAll('[role=menuitem]')].find((x) => x.textContent.includes('프로필·프리셋 관리…'));
      if (item) { item.click(); return true; }
      b.click(); await new Promise((r) => setTimeout(r, 80));
      if (document.querySelector('[data-testid=config-manager]')) return true;
    }
    return false; })()`);
  check('the settings dialog opens', opened && (await until(() => has('[data-testid=config-manager]'))));
  await press('장면 컬렉션');
  await sleep(500);
  await app.evaluate(`[...document.querySelectorAll('[data-testid=config-manager] .list__item')].find((b) => !b.textContent.includes('사용 중'))?.click()`);
  check('a collection has "use this", export and import', (await until(() => has('[data-testid=cfg-use-collection]'))) && (await app.evaluate(`['내보내기', '가져오기'].every((w) => [...document.querySelectorAll('[data-testid=config-manager] button')].some((b) => b.textContent.includes(w)))`)));
  const before = (await app.req('config.list')).items.profile[0].sceneCollectionId;
  await app.evaluate(`${q('[data-testid=cfg-use-collection]')}.click()`);
  check('"use this collection" switches it', await until(async () => (await app.req('config.list')).items.profile[0].sceneCollectionId !== before));

  await press('송출 대상');
  await sleep(500);
  await app.evaluate(`document.querySelector('[data-testid=config-manager] .list__item')?.click()`);
  check('the service list is there', await until(() => app.evaluate(`(${q('[data-testid=service-select]')}?.options.length ?? 0) > 10`)));
  const service = await app.evaluate(`[...${q('[data-testid=service-select]')}.options].map((o) => o.value).find((v) => v === 'Twitch')`);
  await choose('[data-testid=service-select]', service);
  check('the chosen service shows its limits', await until(async () => (await text('[data-testid=service-limits]')).includes('6000')), await text('[data-testid=service-limits]'));
  await app.evaluate(`localStorage.setItem('feature.accountLink', 'on')`); // account screens are hidden in the release build
  const youtube = await app.evaluate(`(() => { const s = [...document.querySelectorAll('[data-testid=config-manager] select')].find((x) => [...x.options].some((o) => o.value === 'youtube')); if (!s) return false;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'youtube'); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  if (!youtube) await app.evaluate(`[...document.querySelectorAll('[data-testid=config-manager] button')].find((b) => b.textContent.includes('YouTube'))?.click()`);
  check('a YouTube channel has the account panel asking for the OAuth client', (await until(() => has('[data-testid=youtube-account]'))) && (await has('[data-testid=yt-client-id]')));
  for (const [platform, port] of [['chzzk', 47621], ['soop', 47622]]) {
    await app.evaluate(`(() => { const s = [...document.querySelectorAll('[data-testid=config-manager] select')].find((x) => [...x.options].some((o) => o.value === '${platform}'));
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, '${platform}'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    check(`a ${platform} channel shows the address to register and asks for the application`,
      (await until(() => has(`[data-testid=${platform}-account] [data-testid=link-client-id]`))) && (await text('[data-testid=link-redirect]')).startsWith(`http://localhost:${port}/callback`));
  }
  await app.evaluate(`[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === '닫기')?.click()`);
  await sleep(500);

  await app.evaluate(`${q('[data-testid=tool-settings]')}?.click()`);
  const focus = await until(() => has('[data-testid=opt-hotkeyFocus]'), 3000) || (await press('화면') && (await until(() => has('[data-testid=opt-hotkeyFocus]'), 3000)));
  if (focus) await choose('[data-testid=opt-hotkeyFocus]', 'offInFocus');
  check('the shortcut focus choice is in the settings and is saved', focus && (await until(async () => (await app.req('settings.get')).hotkeyFocus === 'offInFocus')));

  check('closes normally', (await app.quit()) === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  await app?.quit().catch(() => undefined);
  purgeKeys(data);
  console.log(`CYCLE5_UI passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
