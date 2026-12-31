// S6 (docs/43 §3.5): damaged settings files are restored from backup or set aside, and the program starts.
// Usage: node recover.mjs <new workdir under test-media>   Env: BS_PREVIEW
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
const settings = `${data}/settings`;
const here = dirname(fileURLToPath(import.meta.url));
let failed = 0;
const check = (ok, what, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${extra ? ` — ${extra}` : ''}`); };
const files = () => readdirSync(settings, { recursive: true }).map((p) => String(p).replaceAll('\\', '/'));
const valid = (p) => { try { JSON.parse(readFileSync(`${settings}/${p}`, 'utf8')); return true; } catch { return false; } };

let app = await launch(data);
const scenesBefore = (await app.req('config.list')).items;
await sleep(1500);
check((await app.quit()) === 0, 'first run quits cleanly');
// a second run so that every file has a backup from a previous save
app = await launch(data);
await app.req('scene.create', { name: '복구 확인' }); // a real change, so the collection is saved over a previous one
await sleep(3000);
await app.quit();

const r = spawnSync('py', ['-I', join(here, '..', 'corrupt-settings.py'), settings], { encoding: 'utf8' });
check(r.status === 0, 'four settings files damaged', (r.stdout + r.stderr).trim().slice(0, 200));
const damaged = r.stdout.replace('damaged:', '').split(',').map((s) => s.trim().replaceAll('\\', '/')).filter(Boolean);

app = await launch(data);
await sleep(2000);
check((await app.req('engine.getState')).ready === true, 'the program starts with the damaged files');
const after = (await app.req('config.list')).items;
check(Object.keys(after).every((k) => after[k].length >= 1) && Object.keys(scenesBefore).length === Object.keys(after).length, 'every kind of setting is still listed');
check((await app.quit()) === 0, 'it quits cleanly');
for (const p of damaged.filter((d) => !d.startsWith('presets/recording/'))) check(existsSync(`${settings}/${p}`) && valid(p), `restored: ${p.split('/')[0]}`);
check(files().some((p) => p.startsWith('corrupt/') && p.includes('.')), 'the damaged originals are set aside in corrupt/');
console.log(`RECOVER: ${failed} failed`);
process.exit(failed ? 1 : 0);
