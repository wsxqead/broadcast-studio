// Audio: gain, extra global channels, monitor only, push keys, engine format, mixer options.
// No real device is opened: the extra channel uses a device id Windows does not have.
// Usage: node audio-settings.mjs <new workdir>  Env: BS_PREVIEW
import { mkdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
mkdirSync(work, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
// F13 (0x7C): no program reacts to it.
const key = (up) =>
  spawnSync('powershell', ['-NoProfile', '-Command', `Add-Type -Name K -Namespace W -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, System.UIntPtr e);'; [W.K]::keybd_event(0x7C, 0, ${up ? 2 : 0}, [System.UIntPtr]::Zero)`], { timeout: 20000 });

let app;
try {
  app = await launch(data, { args: ['--dev-template'] });
  const cfg = await app.req('config.list');
  const profile = cfg.items.profile.find((p) => p.id === cfg.activeProfileId);
  const preset = profile.audioPresetId;
  await app.req('config.update', { kind: 'audioPreset', id: preset, data: { desktopDevice: 'disabled', micDevice: 'disabled', mic2Device: '{bs-test-no-such-device}' } });
  await sleep(1000);
  const channel = async (id) => (await app.req('audio.list')).channels.find((c) => c.id === id);
  const mic = await channel('global:mic2');
  check('a second microphone channel exists', mic?.role === 'mic2' && mic.device?.status === 'not_found', JSON.stringify([mic?.role, mic?.device?.status]));

  await app.req('audio.setVolume', { id: 'global:mic2', volumeDb: 6 });
  check('gain above 0 dB is kept', Math.abs((await channel('global:mic2')).volumeDb - 6) < 0.1, String((await channel('global:mic2')).volumeDb));
  check('more than +26 dB is refused', !(await app.raw('audio.setVolume', { id: 'global:mic2', volumeDb: 27 })).ok);

  await app.req('audio.setAdvanced', { id: 'global:mic2', monitoring: true, tracks: [] });
  const only = await channel('global:mic2');
  check('monitor only = monitored and in no track', only.monitoring && only.tracks.length === 0, JSON.stringify([only.monitoring, only.tracks]));
  await app.req('audio.setAdvanced', { id: 'global:mic2', monitoring: false, tracks: [{ track: 1 }] });

  const bind = (action) => app.req('hotkey.set', { bindings: action ? [{ action, arg: 'global:mic2', code: 'F13', ctrl: false, alt: false, shift: false, global: true }] : [] });
  const muted = async () => (await channel('global:mic2')).muted;
  for (const [action, idle, held] of [
    ['audio.pushToTalk', true, false],
    ['audio.pushToMute', false, true],
  ]) {
    await bind(action);
    await sleep(300);
    check(`${action}: not held`, (await muted()) === idle, String(await muted()));
    key(false);
    await sleep(300);
    const during = await muted();
    key(true);
    await sleep(300);
    check(`${action}: held, then released`, during === held && (await muted()) === idle, `${during} -> ${await muted()}`);
    await bind(null);
    await sleep(200);
    check(`${action}: removing it gives the earlier mute state back`, (await muted()) === false);
  }

  await app.req('audio.setMuted', { id: 'global:mic2', muted: true });
  for (const action of ['audio.pushToMute', 'audio.pushToTalk']) {
    await bind(action);
    await sleep(300);
    key(false);
    await sleep(300);
    key(true);
    await sleep(300);
    check(`${action} never undoes the user's own mute`, (await muted()) === true);
    await bind(null);
    await sleep(200);
  }
  await app.req('audio.setMuted', { id: 'global:mic2', muted: false });
  await app.req('settings.set', { audioSampleRate: 44100, audioSpeakers: '5.1', audioNoDucking: true, meterTruePeak: true, meterDecay: 'slow', mixerVertical: true, mixerChannels: [{ id: 'global:mic2', name: 'guest', hidden: true }] });
  const s = await app.req('settings.get');
  check('program audio and mixer settings are saved', s.audioSampleRate === 44100 && s.audioSpeakers === '5.1' && s.meterDecay === 'slow' && s.mixerVertical && s.mixerChannels[0].name === 'guest', JSON.stringify([s.audioSampleRate, s.audioSpeakers]));
  check('an unsupported rate is refused', !(await app.raw('settings.set', { audioSampleRate: 96000 })).ok);
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);

  app = await launch(data, {});
  const log = readFileSync(`${data}/logs/desktop.log`, 'utf8');
  check('the engine starts in the chosen format', log.includes('obs_reset_audio2 ok: 44100 Hz, 6 channel(s)'));
  check('ducking is turned off for this program', log.includes('Windows ducking turned off'), (log.match(/Windows ducking.*/g) ?? ['none']).pop());
  check('the channel keeps its gain after a restart', Math.abs((await channel('global:mic2')).volumeDb - 6) < 0.1, String((await channel('global:mic2'))?.volumeDb));
  await app.quit();
  check('closes normally again', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`AUDIOSETTINGS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
