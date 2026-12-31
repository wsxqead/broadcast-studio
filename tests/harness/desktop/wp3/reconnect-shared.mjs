// A target that is (re)connecting while every other user of its encoders stops must send once it is connected,
// and must still be stoppable. The relay holds back the server's answer, so the connection takes a few seconds
// and the other outputs stop inside it. 127.0.0.1 only.
// Usage: node reconnect-shared.mjs <new workdir> [rounds]   Env: BS_PREVIEW, BS_MEDIAMTX_EXE
import net from 'node:net';
import { launch, startServer, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const rounds = Number(process.argv[3] ?? 2);
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

// Target A (port 1935) is this relay in front of server 1 (port 1936).
const sockets = new Set();
let holdMs = 0; // how long a new connection waits for the server's first answer
let connections = 0;
const relay = net.createServer((client) => {
  connections++;
  const server = net.connect(1936, '127.0.0.1');
  for (const s of [client, server]) {
    sockets.add(s);
    s.on('error', () => undefined).on('close', () => {
      client.destroy();
      server.destroy();
      sockets.delete(s);
    });
  }
  client.pipe(server);
  setTimeout(() => server.pipe(client), holdMs);
});
const cut = () => sockets.forEach((s) => s.destroy());
const received = async () => {
  const r = await (await fetch('http://127.0.0.1:9987/v3/paths/list')).json();
  return r.items.find((p) => p.ready && p.name.endsWith('-A'))?.bytesReceived;
};
const growing = async () => {
  for (let i = 0; i < 5; i++) {
    const a = await received().catch(() => undefined);
    await sleep(2000);
    const b = await received().catch(() => undefined);
    if (a !== undefined && b > a) return true;
  }
  return false;
};

const servers = [];
let app;
try {
  servers.push(startServer(1), startServer(2));
  await new Promise((r, j) => relay.once('error', j).listen(1935, '127.0.0.1', r));
  await sleep(1500);
  app = await launch(`${work}/data`);
  const outputs = (await app.req('output.list')).outputs.filter((o) => /^Local [ABC]/.test(o.name)).sort((a, b) => a.name.localeCompare(b.name));
  const id = Object.fromEntries(['A', 'B', 'C'].map((t, i) => [t, outputs[i].id]));
  const state = async (t) => (await app.req('output.list')).outputs.find((o) => o.id === id[t]).state;
  const waitState = async (t, want, seconds) => {
    for (let i = 0; i < seconds * 4; i++) {
      if ((await state(t)) === want) return true;
      await sleep(250);
    }
    return false;
  };
  for (let round = 1; round <= rounds; round++) {
    // Odd rounds: a reconnect after a cut. Even rounds: a first start while the others are on air.
    const reconnect = round % 2 === 1;
    holdMs = 0;
    await app.req('recording.start');
    for (const t of reconnect ? ['A', 'B', 'C'] : ['B', 'C']) await app.req('output.start', { id: id[t] });
    for (const t of reconnect ? ['A', 'B', 'C'] : ['B', 'C']) await waitState(t, 'Streaming', 20);
    await sleep(3000);
    holdMs = 4000;
    const before = connections;
    if (reconnect) cut();
    else await app.req('output.start', { id: id.A });
    for (let i = 0; i < 100 && connections === before; i++) await sleep(100);
    await sleep(1000); // A is now connecting
    for (const t of ['B', 'C']) await app.req('output.stop', { id: id[t] });
    await app.req('recording.stop');
    for (const t of ['B', 'C']) await waitState(t, 'Idle', 30);
    const back = await waitState('A', 'Streaming', 60);
    const sends = back && (await growing());
    const name = `round ${round} (${reconnect ? 'reconnect' : 'start'})`;
    check(`${name}: A sends`, sends, await state('A'));
    await app.req('output.stop', { id: id.A });
    const ended = await waitState('A', 'Idle', 30);
    check(`${name}: and stops`, ended, await state('A'));
    if (!ended) break;
    await sleep(1000);
  }
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app) check('the program exits normally', (await app.quit()) === 0);
  for (const s of servers) s.kill();
  cut();
  relay.close();
  if (app) purgeKeys(`${work}/data`);
  console.log(`RECONNECT_SHARED passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
