// Life cycle of one RTMP stream (rtmp-stream.c): every way it can start and end, repeated, against a local server
// behind a relay that can hang, refuse or cut. Nothing may stay in a busy state, and the program must still quit.
// Usage: node rtmp-life.mjs <new workdir> [--rounds N] [--low-latency]   Env: BS_PREVIEW, BS_MEDIAMTX_EXE
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { launch, startServer, sleep, purgeKeys } from '../wp1/app.mjs';
import { sample } from './sample.mjs';

const [workArg, ...rest] = process.argv.slice(2);
const rounds = rest.includes('--rounds') ? Number(rest[rest.indexOf('--rounds') + 1]) : 10;
const lowLatency = rest.includes('--low-latency'); // librtmp's own socket thread is used then
const work = workArg.replaceAll('\\', '/');
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

// pass: forward. hang: take the connection and never answer. refuse: close at once.
// cutpublish: reset the program's side just after the server accepted the publish (the send thread exists then).
let mode = 'pass';
const pairs = new Set();
const relay = net.createServer((client) => {
  client.on('error', () => {});
  if (mode === 'refuse') return client.destroy();
  if (mode === 'hang') {
    pairs.add([client]);
    return client.resume();
  }
  const server = net.connect(1936, '127.0.0.1');
  const pair = [client, server];
  pairs.add(pair);
  const end = () => {
    client.destroy();
    server.destroy();
    pairs.delete(pair);
  };
  for (const s of pair) s.on('error', end).on('close', end);
  client.pipe(server);
  server.on('data', (d) => {
    client.write(d);
    if (mode === 'cutpublish' && d.includes('NetStream.Publish.Start')) client.resetAndDestroy();
  });
});
const cut = () => {
  for (const pair of pairs) for (const s of pair) s.destroy();
  pairs.clear();
};

let server;
let app;
try {
  server = startServer(1);
  await new Promise((r, j) => relay.once('error', j).listen(1935, '127.0.0.1', r));
  await sleep(1500);
  app = await launch(`${work}/data`);
  for (const c of (await app.req('audio.list')).channels.filter((x) => x.id.startsWith('global:'))) await app.req('audio.setMuted', { id: c.id, muted: true });
  const out = (await app.req('output.list')).outputs.find((o) => o.name.startsWith('Local A'));
  if (lowLatency) await app.req('config.update', { kind: 'streamPreset', id: out.id, data: { network: { lowLatency: true } } });
  const state = async () => (await app.req('output.list')).outputs.find((o) => o.id === out.id).state;
  const reach = async (wanted, seconds) => {
    const seen = [];
    for (let i = 0; i < seconds * 5; i++) {
      const s = await state();
      if (seen.at(-1) !== s) seen.push(s);
      if (wanted.includes(s)) return { ok: true, seen };
      await sleep(200);
    }
    return { ok: false, seen };
  };
  const start = () => app.req('output.start', { id: out.id });
  const stop = () => app.raw('output.stop', { id: out.id }); // may be rejected when the output already ended
  const ended = async () => {
    const r = await reach(['Idle', 'Failed'], 45);
    await sleep(300);
    return r;
  };

  const cases = {
    'start and stop': async (i) => {
      mode = 'pass';
      await start();
      if (!(await reach(['Streaming'], 20)).ok) return 'did not stream';
      await sleep(300 + i * 40);
      await stop();
      return null;
    },
    'stop while connecting': async (i) => {
      mode = 'hang';
      await start();
      await sleep(100 + i * 60);
      await stop();
      setTimeout(cut, 1500);
      return null;
    },
    'stop just after start': async (i) => {
      mode = 'pass';
      await start();
      await sleep(i * 7);
      await stop();
      return null;
    },
    'connect refused': async () => {
      mode = 'refuse';
      await start();
      const r = await reach(['Failed', 'Reconnecting', 'Idle'], 30);
      if (!r.ok) return r.seen.join('>');
      await stop();
      return null;
    },
    'cut while streaming, reconnect': async () => {
      mode = 'pass';
      await start();
      if (!(await reach(['Streaming'], 20)).ok) return 'did not stream';
      cut();
      if (!(await reach(['Reconnecting'], 20)).ok) return 'no reconnecting';
      if (!(await reach(['Streaming'], 40)).ok) return 'did not come back';
      await sleep(500);
      await stop();
      return null;
    },
    'stop while reconnecting': async (i) => {
      mode = 'pass';
      await start();
      if (!(await reach(['Streaming'], 20)).ok) return 'did not stream';
      mode = i % 2 ? 'hang' : 'refuse';
      cut();
      if (!(await reach(['Reconnecting'], 20)).ok) return 'no reconnecting';
      await sleep(i * 350); // before, during and after a retry
      await stop();
      setTimeout(cut, 1500);
      return null;
    },
    'cut right after publish': async () => {
      mode = 'cutpublish';
      await start();
      await sleep(1200);
      mode = 'pass';
      await sleep(3000);
      await stop();
      return null;
    },
  };

  await sleep(3000);
  const before = sample(app.pid).host;
  for (const [name, run] of Object.entries(cases)) {
    const problems = [];
    await sleep(3000);
    const had = sample(app.pid).host.handles;
    for (let i = 0; i < rounds && problems.length < 2; i++) {
      const problem = await run(i).catch((e) => e.message.slice(0, 200));
      const end = await ended();
      if (problem || !end.ok) problems.push(`#${i} ${problem ?? end.seen.join('>')}`);
      cut();
    }
    check(`${name} x${rounds}`, problems.length === 0, problems.join('; '));
    await sleep(3000);
    console.log(`NOTE handles during "${name}": ${sample(app.pid).host.handles - had}`);
  }
  mode = 'pass';
  await start();
  check('streams normally afterwards', (await reach(['Streaming'], 20)).ok);
  await stop();
  await ended();
  await sleep(5000);
  const after = sample(app.pid).host;
  console.log(`NOTE handles ${before.handles} -> ${after.handles}, threads ${before.threads} -> ${after.threads}`);
  // Quit while streaming: the output is stopped by force and destroyed.
  await start();
  check('streams before the quit', (await reach(['Streaming'], 20)).ok);
  const code = await app.quit();
  check('quits normally while streaming', code === 0, String(code));
  const log = readFileSync(`${work}/data/logs/desktop.log`, 'utf8');
  console.log(`NOTE send thread started but connect failed: ${(log.match(/while attempting to send metadata/g) ?? []).length} times`);
  if (lowLatency) check('the low-latency socket loop was in use', log.includes('New socket loop enabled by user'));
  app = null;
} catch (e) {
  fail++;
  console.log(`FAIL run: ${e.stack ?? e}`);
} finally {
  if (app) {
    check('the program exits normally', (await app.quit()) === 0);
  }
  purgeKeys(`${work}/data`);
  server?.kill();
  relay.close();
  cut();
}
console.log(`RTMPLIFE passed=${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
