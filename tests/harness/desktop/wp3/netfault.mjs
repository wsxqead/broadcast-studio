// WP3 network faults on 127.0.0.1 only: three local targets and one recording; one target is stalled (bytes stop
// moving, connection stays), cut, or loses its server, while the other two and the recording must keep going.
// Usage: node netfault.mjs <new workdir>   Env: BS_PREVIEW, BS_MEDIAMTX_EXE
import { statSync } from 'node:fs';
import net from 'node:net';
import { launch, startServer, sleep, purgeKeys } from '../wp1/app.mjs';
import { sample } from './sample.mjs';

const work = process.argv[2].replaceAll('\\', '/');
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

// Target A (port 1935) is this relay in front of server 1 (port 1936), which also takes target B directly.
const pairs = new Set();
let stalled = false;
let refusing = false;
const relay = net.createServer((client) => {
  if (refusing) return client.destroy();
  const server = net.connect(1936, '127.0.0.1');
  const pair = [client, server];
  pairs.add(pair);
  const end = () => {
    client.destroy();
    server.destroy();
    pairs.delete(pair);
  };
  for (const s of pair) s.on('error', end).on('close', end);
  // While stalled the program's side is not read at all. pause() alone is not enough: pipe() resumes on 'drain'.
  if (!stalled) client.pipe(server);
  server.pipe(client);
});
const stall = (on) => {
  stalled = on;
  for (const [client, server] of pairs) {
    if (!on) client.pipe(server);
    else {
      client.unpipe(server);
      client.pause();
    }
  }
};
const cut = () => {
  for (const pair of pairs) for (const s of pair) s.destroy();
};

const api = { B: 9987, C: 9977 };
/** bytes the server has for the path of target B or C (B's server also holds A behind the relay) */
const received = async (t) => {
  const port = t === 'A' ? api.B : api[t];
  const r = await (await fetch(`http://127.0.0.1:${port}/v3/paths/list`)).json();
  return r.items.find((p) => p.ready && p.name.endsWith(`-${t}`))?.bytesReceived;
};
/** True once the server takes more bytes for the target; a fresh connection gets up to 10 s to be published. */
const growing = async (t) => {
  for (let i = 0; i < 5; i++) {
    const a = await received(t).catch(() => undefined);
    await sleep(2000);
    const b = await received(t).catch(() => undefined);
    if (a !== undefined && b > a) return true;
  }
  return false;
};

const servers = {};
let app;
// The stall below must be shorter than the server's read limit (10 s), or the server drops the stalled target
// before it is looked at. A loaded machine stretched the steps past that: the test servers wait longer.
process.env.MTX_READTIMEOUT = '60s';
try {
  servers.B = startServer(1);
  servers.C = startServer(2);
  await new Promise((r, j) => relay.once('error', j).listen(1935, '127.0.0.1', r));
  await sleep(1500);
  app = await launch(`${work}/data`);
  const outputs = (await app.req('output.list')).outputs.filter((o) => /^Local [ABC]/.test(o.name)).sort((a, b) => a.name.localeCompare(b.name));
  const id = Object.fromEntries(['A', 'B', 'C'].map((t, i) => [t, outputs[i].id]));
  const state = async (t) => (await app.req('output.list')).outputs.find((o) => o.id === id[t]);
  const waitState = async (t, want, seconds) => {
    const seen = [];
    for (let i = 0; i < seconds * 4; i++) {
      const s = (await state(t)).state;
      if (seen.at(-1) !== s) seen.push(s);
      if (s === want) return { ok: true, seen, after: i / 4 };
      await sleep(250);
    }
    return { ok: false, seen };
  };
  const recording = (await app.req('recording.start')).path;
  for (const t of ['A', 'B', 'C']) await app.req('output.start', { id: id[t] });
  for (const t of ['A', 'B', 'C']) check(`${t} streams`, (await waitState(t, 'Streaming', 20)).ok);
  await sleep(3000);
  // Dedicated video memory of the program, to see whether a reconnect leaves encoder surfaces behind.
  const vram = (when) => console.log(`NOTE vram ${when}: ${sample(app.pid).host.gpuMb.toFixed(0)} MB`);
  vram('all streaming');

  // The recording is written in blocks, more than 1.5 s apart at low bitrates: it is watched over the whole check.
  const others = async (when) => {
    const a = statSync(recording).size;
    const s = [(await state('B')).state, (await state('C')).state];
    check(`${when}: B and C keep sending`, s.every((x) => x === 'Streaming') && (await growing('B')) && (await growing('C')), s.join(','));
    for (let i = 0; i < 6 && statSync(recording).size <= a; i++) await sleep(500);
    check(`${when}: the recording keeps growing`, statSync(recording).size > a);
  };

  // 1. stall: the connection stays open but takes nothing
  const before = await state('A');
  stall(true);
  await sleep(5000); // with the checks below: under the server's 10 s read limit
  const during = await state('A');
  // Server 1 gets A through the relay: nothing more may arrive while it is stalled.
  await sleep(1500); // what the relay already held still gets through
  const held = await received('A');
  await sleep(1500);
  check('stall: the server takes nothing more from A', held !== undefined && (await received('A')) === held, `${held}`);
  await others('while A is stalled');
  stall(false);
  await sleep(8000);
  const after = await state('A');
  console.log(`NOTE stall: A dropped frames ${before.droppedFrames} -> ${during.droppedFrames} (${during.state})`);
  check('stall: A sends again when the path clears', (await waitState('A', 'Streaming', 30)).ok && (await growing('A')), after.state);

  // 2. cut with the far end refusing for 15 s
  refusing = true;
  cut();
  const lost = await waitState('A', 'Reconnecting', 10);
  check('cut: A shows that it is reconnecting', lost.ok, lost.seen.join(' > '));
  await others('while A is cut');
  await sleep(10000);
  refusing = false;
  const back = await waitState('A', 'Streaming', 60);
  check('cut: A reconnects by itself', back.ok && (await growing('A')), `${back.seen.join(' > ')} after ${back.after}s`);

  vram('after the cut');

  // 3. the server of target C dies and comes back
  servers.C.kill();
  const gone = await waitState('C', 'Reconnecting', 15);
  check('server down: C shows that it is reconnecting', gone.ok, gone.seen.join(' > '));
  check('server down: A and B keep sending', (await growing('A')) && (await growing('B')));
  await sleep(8000);
  servers.C = startServer(2);
  const again = await waitState('C', 'Streaming', 60);
  check('server back: C reconnects by itself', again.ok && (await growing('C')), `${again.seen.join(' > ')} after ${again.after}s`);

  vram('after the server came back');
  // Stream only (no recording holds the encoder): ten cuts of one target.
  for (const t of ['B', 'C']) await app.req('output.stop', { id: id[t] });
  await app.req('recording.stop');
  for (const t of ['B', 'C']) await waitState(t, 'Idle', 30);
  // Measured only while A really sends: during a reconnect its encoder is released and the figure reads low.
  check('A sends before the reconnects', (await waitState('A', 'Streaming', 60)).ok && (await growing('A')));
  const vramNow = () => sample(app.pid).host.gpuMb;
  const beforeCuts = vramNow();
  for (let i = 0; i < 5; i++) {
    cut();
    const went = await waitState('A', 'Reconnecting', 10);
    const came = await waitState('A', 'Streaming', 60);
    if (!went.ok || !came.ok) check(`reconnect ${i + 1} happens`, false, `${went.seen} / ${came.seen}`);
    await sleep(3000);
  }
  // Each restart of a texture encoder left 33 MB behind at 1080p.
  check('five reconnects of the only output leave no video memory behind', vramNow() - beforeCuts < 40, `${beforeCuts.toFixed(0)} -> ${vramNow().toFixed(0)} MB`);
  check('A still sends after the reconnects', await growing('A'));

  // 4. stopping while a target cannot connect must end
  refusing = true;
  cut();
  await waitState('A', 'Reconnecting', 10);
  const t0 = Date.now();
  await app.req('output.stop', { id: id.A });
  check('stop while reconnecting ends', (await waitState('A', 'Idle', 30)).ok, `${(Date.now() - t0) / 1000}s`);
  refusing = false;
} catch (e) {
  fail++;
  console.log(`FAIL run: ${e.stack ?? e}`);
} finally {
  if (app) check('the program exits normally', (await app.quit()) === 0);
  for (const s of Object.values(servers)) s.kill();
  for (const pair of pairs) for (const s of pair) s.destroy();
  relay.close();
  if (app) purgeKeys(`${work}/data`);
}
console.log(`NETFAULT passed=${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
