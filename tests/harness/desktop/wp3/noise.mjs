// Noise suppression on speech: synthesized voice (Windows speech, offline) with pauses, over white noise.
// Measured on the recorded sound: the level in the pauses must fall and the level of the voice must stay.
// Usage: node noise.mjs <new workdir> [--runs N]   Env: BS_PREVIEW, BS_FFMPEG_BIN
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const [workArg, ...rest] = process.argv.slice(2);
const work = workArg.replaceAll('\\', '/');
const data = `${work}/data`;
if (existsSync(data)) throw new Error(`${work} has been used: give a new folder`);
const m = `${work}/media`;
mkdirSync(m, { recursive: true });
const runs = rest.includes('--runs') ? Number(rest[rest.indexOf('--runs') + 1]) : 5;
const run = (exe, args) => {
  const p = spawnSync(exe, args, { maxBuffer: 256 << 20, timeout: 120000 });
  if (p.status !== 0) throw new Error(`${exe}: ${p.stderr}`);
  return p.stdout;
};
const ffmpeg = (...args) => run(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-v', 'error', '-y', ...args]);

// 6 s of voice, 6 s of pause, looped by the media source; noise runs through both.
const sentence = 'Welcome to the broadcast. Today we are testing the microphone while people talk and while the room is quiet. One two three four five six seven eight nine ten.';
run('powershell.exe', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $v = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like 'en-*' } | Select-Object -First 1; if ($v) { $s.SelectVoice($v.VoiceInfo.Name) }; $s.SetOutputToWaveFile('${m}/voice.wav'); $s.Speak('${sentence}'); $s.Dispose()`]);
ffmpeg('-i', `${m}/voice.wav`, '-f', 'lavfi', '-i', 'anoisesrc=color=white:amplitude=0.02:sample_rate=48000:seed=7', '-filter_complex', '[0:a]aresample=48000,atrim=0:6,apad=whole_dur=12[v];[v][1:a]amix=inputs=2:duration=first:normalize=0', '-ac', '1', '-c:a', 'pcm_s16le', `${m}/talk.wav`);

/** Loud (voice) and quiet (pause) level of a file in dB, from 100 ms windows; independent of where the loop starts. */
const levels = (file) => {
  const raw = ffmpeg('-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-');
  const s = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
  const db = [];
  for (let i = 48000; i + 4800 <= s.length - 4800; i += 4800) {
    let sum = 0;
    for (let k = i; k < i + 4800; k++) sum += s[k] * s[k];
    db.push(10 * Math.log10(sum / 4800 + 1e-12));
  }
  db.sort((a, b) => a - b);
  return { voice: db[Math.floor(db.length * 0.85)], pause: db[Math.floor(db.length * 0.25)] };
};

let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const results = [];
let app;
try {
  app = await launch(data);
  const state = async () => (await app.req('output.list')).recording.state;
  const record = async (ms) => {
    const { path } = await app.req('recording.start');
    for (let i = 0; i < 60 && (await state()) !== 'Streaming'; i++) await sleep(100);
    await sleep(ms);
    await app.req('recording.stop');
    for (let i = 0; i < 100 && (await state()) !== 'Idle'; i++) await sleep(100);
    await sleep(600);
    return path;
  };
  for (const c of (await app.req('audio.list')).channels.filter((x) => x.id.startsWith('global:'))) await app.req('audio.setMuted', { id: c.id, muted: true });
  const type = (await app.req('source.types')).types.find((t) => t.category === 'media').id;
  const sceneId = (await app.req('scene.list')).scenes[0].id;
  // the template's own sounding sources would cover the pauses
  for (const c of (await app.req('audio.list')).channels.filter((x) => !x.id.startsWith('global:'))) await app.req('audio.setMuted', { id: c.id, muted: true });
  const made = await app.req('source.create', { sceneId, type, name: 'talk', settings: { local_file: `${m}/talk.wav`, looping: true } });
  const sourceId = made.sourceId ?? (await app.req('source.list', { sceneId })).items.find((i) => i.itemId === made.itemId).sourceId;
  await sleep(1500);
  const measure = async () => {
    const file = await record(25000);
    const l = levels(file);
    rmSync(file, { force: true });
    return l;
  };
  const before = await measure();
  console.log(`no filter: voice ${before.voice.toFixed(1)} dB, pause ${before.pause.toFixed(1)} dB`);
  for (const method of ['rnnoise', 'speex']) {
    for (let i = 1; i <= runs; i++) {
      await app.req('filter.add', { sourceId, type: 'noise_suppress_filter_v2', name: 'n' });
      await app.req('source.setProperties', { sourceId, filter: 'n', settings: { method, ...(method === 'speex' ? { suppress_level: -30 } : {}) } });
      await sleep(1500);
      const after = await measure();
      await app.req('filter.remove', { sourceId, name: 'n' });
      const pause = after.pause - before.pause;
      const voice = after.voice - before.voice;
      results.push({ method, run: i, pause, voice });
      check(`${method} run ${i}: pauses get quieter, voice stays`, pause <= -10 && Math.abs(voice) <= 4, `pause ${pause.toFixed(1)} dB, voice ${voice.toFixed(1)} dB`);
    }
  }
} catch (e) {
  fail++;
  console.log(`FAIL run: ${e.stack ?? e}`);
} finally {
  if (app) await app.quit();
  purgeKeys(data);
}
writeFileSync(`${work}/summary.json`, JSON.stringify(results, null, 1));
console.log(`RESULT passed=${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
