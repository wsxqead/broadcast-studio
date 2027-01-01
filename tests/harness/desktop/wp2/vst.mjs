// VST 2.x filter (WP2): a DLL outside the standard VST folders can neither be chosen nor get loaded from a
// saved file. For loading and processing, the app under test is given its own %CommonProgramFiles% (the variable
// both the guard and obs-vst follow), so the test plugin sits in a "standard folder" without administrator rights
// and nothing on the PC changes. Third-party plugins and the plugin's editor window are not covered.
// Usage: node vst.mjs <new workdir>  Env: BS_PREVIEW, BS_FFMPEG_BIN, BS_OBS_SRC (obs-studio source), BS_VCVARS
import { spawnSync } from 'node:child_process';
import { mkdirSync, copyFileSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const build = `${work}/build`;
mkdirSync(build, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const source = fileURLToPath(new URL('./vst_test_gain.cpp', import.meta.url));
writeFileSync(`${build}/build.cmd`, `@call "${process.env.BS_VCVARS}" >nul\r\n@cl /nologo /LD /EHsc /O2 /I"${process.env.BS_OBS_SRC}/plugins/obs-vst/vst_header" "${source}" /Fe:bs_test_gain.dll\r\n`);
const made = spawnSync('cmd', ['/c', '.\\build.cmd'], { cwd: build });
if (made.status !== 0) throw new Error(`cl: ${made.stdout}${made.stderr}`);
copyFileSync(`${build}/bs_test_gain.dll`, `${build}/outside.dll`);
mkdirSync(`${work}/common/VST2`, { recursive: true });
copyFileSync(`${build}/bs_test_gain.dll`, `${work}/common/VST2/bs_test_gain.dll`);
// only for the programs started below (Windows rebuilds CommonProgramFiles from CommonProgramW6432)
for (const key of Object.keys(process.env)) if (/^commonprogram(files|w6432)$/i.test(key)) delete process.env[key];
process.env.CommonProgramFiles = process.env.CommonProgramW6432 = `${work}/common`.replaceAll('/', '\\');
const ff = (...args) => spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-hide_banner', '-y', ...args], { encoding: 'utf8' });
ff('-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-af', 'volume=4', '-ac', '2', '-t', '30', `${work}/tone.wav`);

const data = `${work}/data`;
let app;
try {
  app = await launch(data);
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  const state = async () => (await app.req('output.list')).recording.state;
  const loudness = async () => {
    await sleep(500);
    const { path } = await app.req('recording.start');
    for (let i = 0; i < 40 && (await state()) !== 'Streaming'; i++) await sleep(100);
    await sleep(2500);
    await app.req('recording.stop');
    for (let i = 0; i < 60 && (await state()) !== 'Idle'; i++) await sleep(100);
    await sleep(300);
    const out = ff('-ss', '0.5', '-i', path, '-vn', '-af', 'volumedetect', '-f', 'null', '-').stderr;
    return Number(/mean_volume: (-?[\d.]+) dB/.exec(out)?.[1]);
  };
  await app.req('scene.create', { name: 'vst' });
  const scene = (await app.req('scene.list')).scenes.find((s) => s.name === 'vst').id;
  await app.req('scene.select', { sceneId: scene });
  const media = (await app.req('source.types')).types.find((t) => t.category === 'media').id;
  await app.req('source.create', { sceneId: scene, type: media, name: 'tone', settings: { local_file: `${work}/tone.wav`, looping: true } });
  const sourceId = (await app.req('source.list', { sceneId: scene })).items[0].sourceId;
  await sleep(1500);
  const plain = await loudness();

  const filtersOf = async () => (await app.req('filter.list', { sourceId })).filters;
  const properties = async () => (await app.req('source.getProperties', { sourceId, filter: 'vst' })).properties;
  await app.req('filter.add', { sourceId, type: 'vst_filter', name: 'vst' });
  const list = (await properties()).find((p) => p.name === 'plugin_path');
  const listed = (list?.items ?? []).filter((i) => i.value);
  const outside = await app.raw('source.setProperties', { sourceId, filter: 'vst', settings: { plugin_path: `${build}/outside.dll` } });
  check('choosing a DLL that the list does not show is refused', !outside.ok && /not_in_list/.test(outside.error.message), JSON.stringify(outside.error));
  await sleep(1500);
  await app.quit();
  check('closes normally with the VST module and filter', app.exit === 0, `${app.exit}`);

  // a saved file that names a DLL elsewhere (edited, restored or copied from another PC)
  const collections = `${data}/settings/scene-collections`;
  const file = `${collections}/${readdirSync(collections).find((n) => n.endsWith('.json'))}`;
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  let planted = 0;
  const plant = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'vst_filter') {
      node.settings = { ...node.settings, plugin_path: `${build}/outside.dll` };
      planted++;
    }
    Object.values(node).forEach(plant);
  };
  plant(doc);
  doc.sources.push({ id: 'planted', name: 'planted', type: 'vst_filter', settings: { plugin_path: `${build}/outside.dll` } });
  writeFileSync(file, JSON.stringify(doc));
  app = await launch(data);
  await sleep(1500);
  const shown = (await properties()).find((p) => p.name === 'plugin_path');
  const guarded = await loudness();
  const log = readFileSync(`${data}/logs/desktop.log`, 'utf8');
  check('a saved path outside the VST folders is not loaded', planted === 1 && (await filtersOf()).length === 1 && !shown.value && Math.abs(plain - guarded) < 1 && /plugin outside the VST folders/.test(log) && !/User selected new VST plugin: '.*outside\.dll/.test(log), `${planted} ${shown.value} ${plain} -> ${guarded}`);

  check('a saved "source" of the VST filter type is not created', /source type vst_filter not available/.test(log));

  // the plugin in the (stand-in) standard folder
  const installed = listed.find((i) => String(i.value).includes('bs_test_gain'));
  if (!installed) {
    check('the test plugin in the standard folder is listed', false, JSON.stringify(listed));
  } else {
    await app.req('source.setProperties', { sourceId, filter: 'vst', settings: { plugin_path: installed.value } });
    const filtered = await loudness();
    check('the plugin changes the sound by -12 dB', Math.abs(plain - filtered - 12) < 1, `${plain} -> ${filtered}`);
    await sleep(1500);
    await app.quit();
    check('closes normally with a plugin loaded', app.exit === 0, `${app.exit}`);
    app = await launch(data);
    await sleep(1500);
    const after = await loudness();
    check('after restart the plugin is loaded again', Math.abs(plain - after - 12) < 1, `${plain} -> ${after}`);
    // the plugin's internal state: restored from the saved file, and written back when saving
    await app.quit();
    const state4 = Buffer.alloc(4);
    state4.writeFloatLE(0.5);
    const saved = () => JSON.parse(readFileSync(file, 'utf8'));
    const eachVst = (node, visit) => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'vst_filter' && node.settings) visit(node.settings);
      Object.values(node).forEach((n) => eachVst(n, visit));
    };
    const edited = saved();
    eachVst(edited, (s) => Object.assign(s, { chunk_data: state4.toString('base64'), chunk_hash: '' }));
    writeFileSync(file, JSON.stringify(edited));
    app = await launch(data);
    await sleep(1500);
    const half = await loudness();
    check('a saved plugin state is restored (-6 dB)', Math.abs(plain - half - 6) < 1, `${plain} -> ${half}`);
    await app.quit();
    const written = [];
    eachVst(saved(), (s) => written.push(s.chunk_data));
    const expected = Buffer.concat([Buffer.from('BSG1'), state4]).toString('base64');
    check('saving asks the plugin for its state', written.includes(expected), written.join(','));
    app = await launch(data);
    await sleep(1500);
    await app.req('filter.remove', { sourceId, name: 'vst' });
    const removed = await loudness();
    check('removing the filter restores the sound', Math.abs(plain - removed) < 1, `${removed}`);
  }
  await app.quit();
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`VST passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
