// The guest pages and the source page against the real server: join, approval, two-way call, mobile layout,
// external-program mode, removal, bad invite, server restart. Usage: node web.mjs <new workdir>
import { browser, checker, collabServer, joinAs, sleep } from './lib.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const { check, done } = checker();
const pages = [];
let server;
try {
  server = await collabServer(work);
  const room = await server.host('POST', '/rooms', { name: '웹 시험', maxParticipants: 4 });
  const open = async (i, url, opts) => {
    const p = await browser(work, i, url, opts);
    pages.push(p);
    return p;
  };
  const people = async () => (await server.host('GET', `/rooms/${room.id}`)).participants;

  const a = await open(0, room.inviteUrl);
  const b = await open(1, room.inviteUrl, { mobile: true });
  const c = await open(2, room.inviteUrl);
  await joinAs(a, '빨강');
  await joinAs(b, '초록');
  await joinAs(c, '파랑', { external: true });
  check('guests wait in the lobby', (await a.until(`!!document.querySelector('[data-testid=waiting]')`)) && (await people()).filter((p) => p.status === 'waiting').length === 3);
  check('nobody is connected before approval', (await people()).every((p) => !p.connected));
  for (const p of await people()) await server.host('POST', `/rooms/${room.id}/participants/${p.id}/approve`);
  const connected = `document.querySelector('[data-testid=state]')?.textContent === '연결됨'`;
  check('all three connect', (await a.until(connected)) && (await b.until(connected)) && (await c.until(connected)));
  // Every tile with a moving picture, as [name, width].
  const tiles = (page) => page.evaluate(`[...document.querySelectorAll('.tile')].map((t) => [t.querySelector('figcaption').textContent, t.querySelector('video')?.videoWidth ?? 0, t.querySelectorAll('video').length])`);
  check('a sees the mobile guest\'s picture', await a.until(`[...document.querySelectorAll('.tile')].some((t) => t.textContent.includes('초록') && t.querySelector('video')?.videoWidth > 0)`), await tiles(a));
  check('and the other way round', await b.until(`[...document.querySelectorAll('.tile')].some((t) => t.textContent.includes('빨강') && t.querySelector('video')?.videoWidth > 0)`), await tiles(b));
  check('others are watched in the low layer', await a.until(`[...document.querySelectorAll('.tile')].filter((t) => !t.textContent.includes('(나)')).every((t) => (t.querySelector('video')?.videoWidth ?? 0) <= 640)`), await tiles(a));
  const sounds = (page) => page.evaluate(`[...document.querySelectorAll('.tile')].map((t) => ({ self: t.textContent.includes('(나)'), playing: [...t.querySelectorAll('video')].filter((v) => !v.muted && v.srcObject?.getAudioTracks().length).length }))`);
  const heard = await sounds(a);
  check('a hears the other two and never itself', heard.filter((x) => !x.self && x.playing === 1).length === 2 && heard.find((x) => x.self)?.playing === 0, heard);
  check('the external-program guest sends no camera but gets addresses', await c.until(`document.querySelectorAll('.addresses input').length === 4`) && (await people()).find((p) => p.name === '파랑').tracks.every((t) => t.source !== 'CAMERA'), (await people()).find((p) => p.name === '파랑').tracks);
  const layout = await b.evaluate(`[innerWidth, document.documentElement.scrollWidth, [...document.querySelectorAll('nav button')].map((x) => x.textContent)]`);
  check('the phone layout fits the screen', layout[1] <= layout[0], layout);
  await b.shot(`${work}/mobile.png`);
  await a.shot(`${work}/desktop.png`);

  const info = (await people()).find((p) => p.name === '빨강');
  const s = await open(3, info.sourceUrl);
  check('the source page shows that guest at full size', await s.until(`document.querySelector('video')?.videoWidth >= 1280 && getComputedStyle(document.querySelector('video')).visibility === 'visible'`, 20000), await s.evaluate(`[document.title, document.querySelector('video')?.videoWidth]`));
  check('with their sound', await s.until(`!!document.querySelector('audio')?.srcObject?.getAudioTracks().length`));
  check('the source page is not listed as a participant', (await people()).length === 3);

  await a.evaluate(`[...document.querySelectorAll('nav button')].find((x) => x.textContent === '카메라 끄기').click()`);
  check('a camera switched off leaves no frozen picture', await s.until(`getComputedStyle(document.querySelector('video')).visibility === 'hidden'`));
  await a.evaluate(`[...document.querySelectorAll('nav button')].find((x) => x.textContent === '카메라 켜기').click()`);
  check('and it returns', await s.until(`getComputedStyle(document.querySelector('video')).visibility === 'visible'`));

  await a.send('Page.reload');
  check('a reload comes back without a new approval', (await a.until(connected, 20000)) && (await people()).length === 3);
  check('and the source page follows', await s.until(`document.querySelector('video')?.videoWidth > 0 && getComputedStyle(document.querySelector('video')).visibility === 'visible'`, 20000));

  await server.host('POST', `/rooms/${room.id}/participants/${info.id}/kick`);
  check('a removed guest is told so', await a.until(`document.querySelector('[data-testid=error]')?.textContent.includes('내보내졌')`));
  check('and disappears from the air', await s.until(`!document.querySelector('audio').srcObject && getComputedStyle(document.querySelector('video')).visibility === 'hidden'`));
  check('and from the others', await b.until(`![...document.querySelectorAll('.tile')].some((t) => t.textContent.includes('빨강'))`));

  const bad = await open(4, `${server.cfg.publicUrl}/join#wrong-code`);
  await joinAs(bad, '나쁜');
  check('a wrong invite is refused', await bad.until(`document.querySelector('[data-testid=error]')?.textContent.includes('초대 링크')`));

  await server.host('DELETE', `/rooms/${room.id}`);
  check('closing the room ends every call', (await b.until(`document.querySelector('[data-testid=error]')?.textContent.includes('종료')`)) && (await c.until(`document.querySelector('[data-testid=error]')?.textContent.includes('종료')`)));
} catch (e) {
  check('run', false, e.stack ?? String(e));
} finally {
  for (const p of pages) await p.close().catch(() => undefined);
  await sleep(300);
  server?.stop();
  process.exit(done('COLLAB_WEB') ? 1 : 0);
}
