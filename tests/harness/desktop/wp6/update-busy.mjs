// Carry-over (docs/45 §1.31): a downloaded, verified update is not installed while streaming or recording.
// Needs an INSTALLED-layout dev build whose trusted key signed the feed (throwaway key), and local servers only.
// Usage: node update-busy.mjs <new workdir> <feed dir>   Env: BS_PREVIEW (that install), BS_MEDIAMTX_EXE
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, startServer, sleep } from '../wp1/app.mjs';

const [work, feed] = process.argv.slice(2).map((p) => p.replaceAll('\\', '/'));
const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
mkdirSync(work, { recursive: true });
let failed = 0;
const check = (ok, what, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${extra ? ` — ${extra}` : ''}`); };

const web = spawn('py', ['-I', join(repo, 'scripts/release/serve-feed.py'), feed], { stdio: ['ignore', 'pipe', 'ignore'] });
const port = await new Promise((r) => web.stdout.once('data', (d) => r(Number(String(d).trim()))));
let server;
let app;
try {
  server = startServer(0);
  await sleep(1500);
  app = await launch(`${work}/data`, { args: ['--dev-template', '--update-url', `http://127.0.0.1:${port}/update-manifest.json`] });
  const until = async (want) => {
    let s;
    for (let i = 0; i < 40; i++) {
      s = await app.req('update.getState');
      if (s.state === want || s.state === 'error') break;
      await sleep(500);
    }
    return s;
  };
  await app.req('update.check');
  let s = await until('available');
  check(s.state === 'available', 'the signed local feed is offered', JSON.stringify(s).slice(0, 160));
  await app.req('update.download');
  s = await until('ready');
  check(s.state === 'ready', 'the installer is downloaded and verified', s.state);
  const refused = async (code, when) => {
    const m = await app.raw('update.apply');
    check(!m.ok && m.error.code === `update_${code}`, `install is refused ${when}`, JSON.stringify(m.error ?? m.result).slice(0, 120));
  };
  const out = (await app.req('output.list')).outputs.find((o) => /^Local A/.test(o.name));
  await app.req('output.start', { id: out.id });
  const live = async () => (await app.req('output.list')).outputs.find((o) => o.id === out.id);
  for (let i = 0; i < 20 && (await live()).state !== 'Streaming'; i++) await sleep(500);
  check((await live()).state === 'Streaming', 'streaming to the local server', (await live()).state);
  await refused('busy-streaming', 'while streaming');
  await app.req('recording.start');
  await sleep(1500);
  await app.req('output.stop', { id: out.id });
  await sleep(2500);
  await refused('busy-recording', 'while recording');
  await app.req('recording.stop');
  check(app.exit === null, 'the program kept running');
  check((await app.quit()) === 0, 'it quits cleanly');
} catch (e) {
  check(false, 'the run completed', e.message.slice(0, 300));
  if (app && app.exit === null) app.proc.kill();
} finally {
  server?.kill();
  web.kill();
}
console.log(`UPDATE-BUSY: ${failed} failed`);
process.exit(failed ? 1 : 0);
