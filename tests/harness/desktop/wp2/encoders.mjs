// Encoder settings (WP2): every value the encoders report is used for a real short recording, and the file is
// read back with ffprobe. Own data folder, desktop sound muted, nothing leaves this PC.
// Usage: node encoders.mjs <new workdir>   Env: BS_PREVIEW, BS_FFMPEG_BIN
import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const probe = (file) => {
  const p = spawnSync(`${process.env.BS_FFMPEG_BIN}/ffprobe.exe`, ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=codec_name,profile,has_b_frames,width,height,nb_read_frames', '-of', 'json', file], { encoding: 'utf8' });
  return p.status === 0 ? (JSON.parse(p.stdout).streams[0] ?? {}) : {};
};

let app;
try {
  app = await launch(data);
  for (const c of (await app.req('audio.list')).channels.filter((x) => x.id.startsWith('global:'))) await app.req('audio.setMuted', { id: c.id, muted: true });
  const kinds = (await app.req('engine.getState')).capabilities.videoEncoders.map((e) => e.kind);
  console.log('  registered:', kinds.join(' '));
  const doc = async (kind) => (await app.req('config.list')).items[kind];
  const rec = (await doc('recordingPreset'))[0].id;
  const state = async () => (await app.req('output.list')).recording.state;
  const update = async (video) => {
    for (let i = 0; i < 20; i++) {
      const r = await app.raw('config.update', { kind: 'recordingPreset', id: rec, data: { video } });
      if (r.ok || !/recording_on/.test(r.error.message)) return r;
      await sleep(250);
    }
  };
  await app.req('config.update', { kind: 'recordingPreset', id: rec, data: { encoderMode: 'own', container: 'mkv' } });
  const record = async () => {
    const r = await app.raw('recording.start');
    if (!r.ok) return { error: r.error.message };
    for (let i = 0; i < 40 && (await state()) !== 'Streaming'; i++) await sleep(100);
    if ((await state()) !== 'Streaming') {
      await app.raw('recording.stop');
      return { error: `state ${await state()}` };
    }
    await sleep(900);
    await app.req('recording.stop');
    for (let i = 0; i < 80 && (await state()) !== 'Idle'; i++) await sleep(100);
    await sleep(300);
    const path = r.result.path;
    return { path, ...probe(path), size: statSync(path).size };
  };
  const codec = { nvenc: 'h264', hevc: 'hevc', x264: 'h264', av1: 'av1', svt_av1: 'av1', aom_av1: 'av1' };

  for (const kind of kinds) {
    const set = await update({ encoder: kind, rateControl: 'cbr', bitrateKbps: 4000, settings: {} });
    check(`${kind}: chosen`, set.ok, set.ok ? '' : set.error.message);
    const info = await app.req('encoder.getProperties', { encoder: kind });
    const rates = info.rateControls.map((r) => r.value);
    console.log(`  ${kind} options: ${info.properties.map((p) => p.name).join(' ')} | rate: ${rates.join(' ')}`);
    check(`${kind}: the preset fields are not offered again`, !info.properties.some((p) => ['rate_control', 'bitrate', 'keyint_sec', 'cqp', 'crf'].includes(p.name)));
    const good = async (label, video, expect = () => true) => {
      const u = await update({ settings: {}, rateControl: 'cbr', ...video });
      if (!u.ok) return check(`${kind}: ${label}`, false, u.error.message);
      const r = await record();
      check(`${kind}: ${label}`, !r.error && r.codec_name === codec[kind] && Number(r.nb_read_frames) > 30 && expect(r), r.error ?? `${r.codec_name} ${r.profile} b=${r.has_b_frames} frames=${r.nb_read_frames} ${r.size}B`);
    };
    for (const rateControl of rates) await good(`rate control ${rateControl}`, { rateControl, cqLevel: 23 });
    for (const p of info.properties) {
      if (p.type === 'list') {
        for (const item of p.items.filter((i) => !i.disabled)) {
          const profileWanted = p.name === 'profile' && item.value ? String(item.value).toLowerCase() : '';
          await good(`${p.name}=${item.value === '' ? '(none)' : item.value}`, { settings: { [p.name]: item.value } }, (r) =>
            !profileWanted || r.profile.toLowerCase().replaceAll(' ', '').includes(profileWanted.replace('main10', 'main10')));
        }
      } else if (p.type === 'bool') await good(`${p.name}=${!p.value}`, { settings: { [p.name]: !p.value } });
    }
    if (info.properties.some((p) => p.name === 'bf')) {
      await good('no B-frames when bf=0', { settings: { bf: 0 } }, (r) => r.has_b_frames === 0);
      await good('B-frames when bf=2', { settings: { bf: 2 } }, (r) => r.has_b_frames > 0);
    }
    const textKey = info.properties.find((p) => p.name === 'opts' || p.name === 'x264opts')?.name;
    if (textKey) await good(`own option text (${textKey})`, { settings: { [textKey]: kind === 'x264' ? 'bframes=0' : kind === 'hevc' ? 'level=5.1' : 'level=4.2' } }, (r) => kind !== 'x264' || r.has_b_frames === 0);
    if (textKey === 'opts') {
      await update({ settings: { opts: 'gpu=0' } });
      const bad = await record();
      check(`${kind}: an option the plugin does not know stops the start with its message`, !!bad.error, bad.error);
      const msg = (await app.req('output.list')).recording.error ?? '';
      check(`${kind}: the message has no markup`, !msg.includes('<br>'), msg.slice(0, 120));
    }
    check(`${kind}: an unknown setting is refused`, !(await update({ settings: { nonsense: 1 } })).ok);
    check(`${kind}: a reserved key is refused`, !(await update({ settings: { rate_control: 'CQP' } })).ok);
    const listProp = info.properties.find((p) => p.type === 'list');
    if (listProp) check(`${kind}: a value not in the list is refused`, !(await update({ settings: { [listProp.name]: 'no-such-value' } })).ok);
  }
  check('an encoder this PC does not have is refused', !(await update({ encoder: kinds.includes('qsv') ? 'amf' : 'qsv', settings: {} })).ok);

  // switching the encoder drops the old encoder's settings
  await update({ encoder: 'x264', settings: { tune: 'zerolatency' } });
  await update({ encoder: 'nvenc' });
  const after = (await doc('recordingPreset')).find((d) => d.id === rec).video;
  check('settings do not carry over to another encoder', !after.settings, JSON.stringify(after));

  // stream presets: same settings share the encoder, different ones do not
  const streams = await doc('streamPreset');
  const setStream = (i, video) => app.req('config.update', { kind: 'streamPreset', id: streams[i].id, data: { video } });
  const groups = async () => (await app.req('preflight.run', {})).summary;
  for (const i of [0, 1, 2]) await setStream(i, { encoder: 'nvenc', width: 1280, height: 720, fpsDivisor: 1, bitrateKbps: 3000, keyintSec: 2, encoderMode: 'shared', rateControl: 'cbr', settings: { preset: 'p4' } });
  const same = await groups();
  await setStream(1, { settings: { preset: 'p6' } });
  const differ = await groups();
  check('outputs with equal settings share one encoder, others do not', differ.videoEncoders === same.videoEncoders + 1, `${same.videoEncoders} -> ${differ.videoEncoders}`);
  await setStream(1, { settings: { preset: 'p6', profile: 'baseline' } });
  await app.req('config.update', { kind: 'recordingPreset', id: rec, data: { encoderMode: 'stream', streamPresetId: streams[1].id } });
  const shared = await record();
  check('a recording with the stream\'s encoder takes its settings', shared.profile === 'Constrained Baseline' && shared.width === 1280, `${shared.error ?? ''} ${shared.profile} ${shared.width}x${shared.height}`);
  await setStream(1, { settings: { preset: 'p6' } });

  await app.quit();

  app = await launch(data);
  const kept = (await doc('streamPreset')).find((d) => d.id === streams[1].id).video;
  check('encoder settings are still there after a restart', kept.settings?.preset === 'p6', JSON.stringify(kept.settings));
  await app.quit();
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`ENCODERS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
