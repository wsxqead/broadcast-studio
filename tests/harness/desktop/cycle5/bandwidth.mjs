// ENV-11: the setup wizard's upload measurement, against local servers only. A relay in front of the server
// limits the rate, so the measured number can be compared with a known one. The server choice runs against a list
// of local addresses. Nothing leaves this machine.
// Usage: node bandwidth.mjs <new workdir>   Env: BS_PREVIEW, BS_MEDIAMTX_EXE, BS_FFMPEG_BIN
import net from 'node:net';
import { spawn } from 'node:child_process';
import { launch, startServer, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

// Port 1935 (channel "Local A") is this relay in front of server 1 (port 1936).
let limitKbps = 0; // 0 = unlimited
let refusing = false;
let sent = Buffer.alloc(0); // the first bytes the program sends on a connection
const sockets = new Set();
const relay = net.createServer((client) => {
  if (refusing) return client.destroy();
  const server = net.connect(1936, '127.0.0.1');
  for (const s of [client, server]) {
    sockets.add(s);
    s.on('error', () => undefined).on('close', () => {
      client.destroy();
      server.destroy();
      sockets.delete(s);
    });
  }
  let due = Date.now();
  client.on('data', (chunk) => {
    if (sent.length < 8192) sent = Buffer.concat([sent, chunk]);
    server.write(chunk);
    if (!limitKbps) return;
    due = Math.max(due, Date.now() - 50) + (chunk.length * 8) / limitKbps; // ms this chunk takes on such a line
    const wait = due - Date.now();
    if (wait > 5) {
      client.pause();
      setTimeout(() => client.resume(), wait);
    }
  });
  server.pipe(client);
});

// Not spawnSync: that would stop the relay above, and with it the measurement being looked at.
const output = (cmd, args) =>
  new Promise((done) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    const parts = [];
    const timer = setTimeout(() => p.kill(), 15000);
    p.stdout.on('data', (d) => parts.push(d));
    p.on('close', () => (clearTimeout(timer), done(Buffer.concat(parts))));
  });

let servers;
let app;
try {
  servers = startServer(1);
  await new Promise((r, j) => relay.once('error', j).listen(1935, '127.0.0.1', r));
  await sleep(1500);
  // Stand-ins for Twitch's server list: one that answers nothing, the limiting relay and the server itself.
  const list = 'Dead|rtmp://127.0.0.1:1999/live;Relay|rtmp://127.0.0.1:1935/live;Direct|rtmp://127.0.0.1:1936/live';
  app = await launch(`${work}/data`, { args: ['--dev-template', '--ingest-test-list', list] });
  const channel = (await app.req('output.list')).outputs.find((o) => o.name.startsWith('Local A'));
  const results = () => app.evaluate(`window.__ev.filter((e) => e.event === 'bandwidthTest.result').map((e) => e.data)`);
  const start = (kbps) => app.raw('bandwidthTest.start', { streamPresetId: channel.id, bitrateKbps: kbps });
  const measure = async (kbps, during) => {
    const seen = (await results()).length;
    const reply = await start(kbps);
    if (!reply.ok) return { refused: reply.error };
    if (during) await during();
    for (let i = 0; i < 80; i++) {
      const all = await results();
      if (all.length > seen) return all.at(-1);
      await sleep(500);
    }
    return { silent: true };
  };

  // What arrives at the server while measuring: a black picture and silence.
  let picture = [];
  let sound = -1;
  const open = await measure(4000, async () => {
    await sleep(6000);
    const list = await (await fetch('http://127.0.0.1:9987/v3/paths/list')).json();
    const path = list.items.find((p) => p.ready)?.name;
    const url = `rtmp://127.0.0.1:1936/${path}`;
    const ffmpeg = `${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`;
    picture = [...(await output(ffmpeg, ['-v', 'error', '-rw_timeout', '8000000', '-i', url, '-frames:v', '1', '-vf', 'scale=1:1:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']))];
    const pcm = await output(ffmpeg, ['-v', 'error', '-rw_timeout', '8000000', '-i', url, '-t', '1', '-vn', '-ac', '1', '-f', 's16le', '-']);
    sound = pcm.length ? 0 : -1;
    for (let i = 0; i + 1 < pcm.length; i += 2) sound = Math.max(sound, Math.abs(pcm.readInt16LE(i)));
  });
  check('an open line carries the rate', open.ok && open.verdict === 'ok' && open.droppedFrames === 0 && Math.abs(open.measuredKbps - 4064) < 600, JSON.stringify(open));
  check('the server receives a black picture, not the program', picture.length === 3 && picture.every((v) => v < 12), JSON.stringify(picture));
  check('and silence', sound >= 0 && sound < 40, `${sound}`);
  check('a custom server gets the key as stored', !sent.toString('latin1').includes('bandwidthtest'));

  limitKbps = 1500;
  const narrow = await measure(4000);
  limitKbps = 0;
  check('a 1500 kbps line is measured as about that', narrow.ok && narrow.verdict === 'limited' && narrow.droppedFrames > 0 && narrow.measuredKbps > 1100 && narrow.measuredKbps < 1900, JSON.stringify(narrow));
  check('and a lower rate is suggested from it', narrow.suggestedKbps >= 700 && narrow.suggestedKbps <= 1400 && narrow.suggestedKbps < narrow.measuredKbps, `${narrow.suggestedKbps}`);

  refusing = true;
  const none = await measure(4000);
  refusing = false;
  check('no server, no number', none.ok === false && none.error === 'connect' && none.measuredKbps === undefined, JSON.stringify(none));

  const seen = (await results()).length;
  await start(4000);
  await sleep(2000);
  await app.req('bandwidthTest.cancel');
  await sleep(3000);
  const paths = await (await fetch('http://127.0.0.1:9987/v3/paths/list')).json();
  check('cancel stops sending and reports nothing', (await results()).length === seen && !paths.items.some((p) => p.ready), `${paths.items.length}`);

  const broken = await measure(4000, async () => {
    await sleep(5000);
    sockets.forEach((s) => s.destroy());
  });
  check('a connection lost half way gives no number', broken.ok === false && broken.error === 'lost' && broken.measuredKbps === undefined, JSON.stringify(broken));

  const stopped = await measure(4000, async () => {
    await sleep(2000);
    await app.req('recording.start');
  });
  check('a recording that starts ends the measurement', stopped.error === 'aborted', JSON.stringify(stopped));
  const busy = await measure(4000);
  check('and none starts while recording', String(busy.refused?.message).startsWith('on_air'), JSON.stringify(busy));
  await app.req('recording.stop');
  await sleep(2000);

  // Twitch: the same server stands in for Twitch's; only the key differs.
  const doc = (await app.req('config.list')).items.streamPreset.find((p) => p.id === channel.id);
  await app.req('config.update', { kind: 'streamPreset', id: channel.id, data: { service: { ...doc.service, adapter: 'twitch' } } });
  sent = Buffer.alloc(0);
  const twitch = await measure(3000);
  check('a Twitch channel is measured in bandwidth test mode', twitch.ok && sent.toString('latin1').includes('?bandwidthtest=true'), JSON.stringify(twitch));

  // ---- server choice
  const events = (name) => app.evaluate(`window.__ev.filter((e) => e.event === '${name}').map((e) => e.data)`);
  const probed = (await events('bandwidthTest.servers')).length;
  const asked = await app.raw('bandwidthTest.servers', { streamPresetId: channel.id });
  for (let i = 0; i < 40 && (await events('bandwidthTest.servers')).length === probed; i++) await sleep(500);
  const found = (await events('bandwidthTest.servers')).at(-1)?.servers ?? [];
  check('each server is timed and the one that answers nothing comes last', asked.ok && found.length === 3 && found[0].ms >= 0 && found[1].ms >= 0 && found[2].name === 'Dead' && found[2].ms === -1, JSON.stringify(found));
  const made = await app.raw('bandwidthTest.start', { streamPresetId: channel.id, bitrateKbps: 3000, server: 'rtmp://127.0.0.1:2000/live' });
  check('an address that is not on the list is refused', !made.ok && made.error.message.startsWith('bw_manual'), JSON.stringify(made.error ?? null));
  await app.req('config.update', { kind: 'streamPreset', id: channel.id, data: { service: { ...doc.service, adapter: 'custom-rtmp' } } });
  const own = await app.raw('bandwidthTest.servers', { streamPresetId: channel.id });
  check('a server of the user\'s own has no choice to make', !own.ok && own.error.message.startsWith('bw_manual'), JSON.stringify(own.error ?? null));
  await app.req('config.update', { kind: 'streamPreset', id: channel.id, data: { service: { ...doc.service, adapter: 'twitch', settings: { ...doc.service.settings, server: 'rtmps://127.0.0.1:1938/live' } } } });
  const secure = await app.raw('bandwidthTest.servers', { streamPresetId: channel.id });
  check('a channel on RTMPS is not moved to a plain address', !secure.ok && secure.error.message.startsWith('bw_manual'), JSON.stringify(secure.error ?? null));

  // The wizard shows it.
  await app.req('config.update', { kind: 'streamPreset', id: channel.id, data: { service: { ...doc.service, adapter: 'custom-rtmp' } } });
  const has = (selector) => app.evaluate(`!!document.querySelector('${selector}')`);
  await app.click('button', '도움말');
  await sleep(300);
  await app.click('[role=menuitem]', '방송 설정 마법사');
  await sleep(800);
  for (let i = 0; i < 8 && !(await has('[data-testid=wiz-bandwidth]')); i++) {
    await app.click('[data-testid=wiz-next]');
    await sleep(300);
  }
  check('the wizard offers the measurement with the channel to use', await has('[data-testid=wiz-bandwidth-run]'));
  limitKbps = 1500;
  // the channel behind the limiting relay
  await app.evaluate(`(() => { const s = document.querySelector('[data-testid=wiz-bandwidth-channel]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, '${channel.id}'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(300);
  await app.click('[data-testid=wiz-bandwidth-run]');
  for (let i = 0; i < 60 && !(await has('[data-testid=wiz-bandwidth-result]')); i++) await sleep(500);
  limitKbps = 0;
  const shown = await app.evaluate(`document.querySelector('[data-testid=wiz-bandwidth-result]')?.textContent ?? ''`);
  check('and says what the line carried', /감당하지 못했습니다/.test(shown), shown);
  await app.click('[data-testid=wiz-bandwidth-use]');
  await sleep(300);
  const taken = await app.evaluate(`document.querySelector('[data-testid=wiz-bitrate]')?.value`);
  check('the suggestion is applied when chosen', Number(taken) >= 500 && Number(taken) < 1500, taken);

  // The wizard chooses a server: the channel starts on the limiting relay, which cannot carry the rate.
  const serverOf = async () => (await app.req('config.list')).items.streamPreset.find((p) => p.id === channel.id).service.settings.server;
  await app.req('config.update', { kind: 'streamPreset', id: channel.id, data: { service: { ...doc.service, adapter: 'twitch' } } });
  await sleep(800);
  limitKbps = 800;
  await app.click('[data-testid=wiz-server-auto]');
  for (let i = 0; i < 90 && !(await has('[data-testid=wiz-server-result]')); i++) await sleep(500);
  limitKbps = 0;
  const chosen = await app.evaluate(`document.querySelector('[data-testid=wiz-server-result]')?.textContent ?? ''`);
  check('the server that carried the rate is suggested, and nothing changes yet', /Direct/.test(chosen) && (await serverOf()).endsWith(':1935/live'), chosen);
  await app.click('[data-testid=wiz-server-use]');
  await sleep(800);
  check('the channel gets it when the user takes it', (await serverOf()) === 'rtmp://127.0.0.1:1936/live', await serverOf());
  check('closes normally', (await app.quit()) === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  await app?.quit().catch(() => undefined);
  servers?.kill();
  sockets.forEach((s) => s.destroy());
  relay.close();
  if (app) purgeKeys(`${work}/data`);
  console.log(`CYCLE5_BANDWIDTH passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
