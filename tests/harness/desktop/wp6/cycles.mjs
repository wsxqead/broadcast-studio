// S3 (docs/43 §3.5): start and close the program many times, half of them while recording.
// Usage: node cycles.mjs <new workdir> [count]   Env: BS_PREVIEW
import { mkdirSync, readFileSync } from 'node:fs';
import { launch, sleep } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const count = Number(process.argv[3] ?? 100);
const data = `${work}/data`;
mkdirSync(work, { recursive: true });
let ok = 0;
const bad = [];
for (let i = 1; i <= count; i++) {
  let app;
  try {
    app = await launch(data);
    if (i % 2 === 0) {
      await app.req('recording.start');
      await sleep(1500);
    }
    const code = await app.quit();
    const log = readFileSync(`${data}/logs/desktop.log`, 'utf8');
    if (code === 0 && /RESULT ok/.test(log)) ok++;
    else bad.push(`${i}: exit ${code}`);
  } catch (e) {
    bad.push(`${i}: ${e.message.slice(0, 200)}`);
    if (app && app.exit === null) app.proc.kill();
  }
  if (i % 10 === 0) console.log(`cycle ${i}: ${ok} clean`);
}
for (const b of bad) console.log(`FAIL ${b}`);
console.log(`CYCLES passed=${ok}/${count}`);
process.exit(bad.length ? 1 : 0);
