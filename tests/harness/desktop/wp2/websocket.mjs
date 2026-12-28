// External control (WP2): the obs-websocket v5 subset against the real program. Off by default, password
// required, this PC only, requests and events, port conflict, restart. The client is written here from the
// protocol; third-party controllers are not exercised. Everything stays on this PC.
// Usage: node websocket.mjs <new workdir>  Env: BS_PREVIEW
import { createHash } from 'node:crypto';
import { createServer, connect } from 'node:net';
import { networkInterfaces } from 'node:os';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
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
const PORT = 4476;
const sha = (s) => createHash('sha256').update(s).digest('base64');
const reachable = (host, port) =>
  new Promise((done) => {
    const s = connect({ host, port, timeout: 1500 });
    const end = (ok) => (s.destroy(), done(ok));
    s.on('connect', () => end(true));
    s.on('error', () => end(false));
    s.on('timeout', () => end(false));
  });

/** A controller: resolves once identified (or closed). */
function controller(password, { identify = true } = {}) {
  return new Promise((done) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, 'obswebsocket.json');
    const c = { ws, events: [], waiting: new Map(), next: 1, closed: null, identified: false };
    c.req = (requestType, requestData) =>
      new Promise((res) => {
        const requestId = String(c.next++);
        c.waiting.set(requestId, res);
        ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
        setTimeout(() => res({ requestStatus: { result: false, code: -1 } }), 5000);
      });
    c.batch = (requests, haltOnFailure = false) =>
      new Promise((res) => {
        const requestId = `b${c.next++}`;
        c.waiting.set(requestId, res);
        ws.send(JSON.stringify({ op: 8, d: { requestId, haltOnFailure, requests } }));
        setTimeout(() => res({ results: null }), 5000);
      });
    ws.onmessage = (m) => {
      const { op, d } = JSON.parse(m.data);
      if (op === 0) {
        if (!identify) return done(c);
        const auth = sha(sha(password + d.authentication.salt) + d.authentication.challenge);
        ws.send(JSON.stringify({ op: 1, d: { rpcVersion: 1, authentication: auth } }));
      } else if (op === 2) {
        c.identified = true;
        done(c);
      } else if (op === 5) c.events.push(d);
      else if (op === 7 || op === 9) c.waiting.get(d.requestId)?.(d);
    };
    ws.onclose = (e) => {
      c.closed = e.code;
      done(c);
    };
    ws.onerror = () => done(c); // a connection refused outright reports no close
  });
}

let app;
let blocker;
try {
  app = await launch(data);
  for (const ch of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: ch.id, muted: true });
  const first = await app.req('websocket.get');
  check('off by default, nothing listens', !first.enabled && !first.listening && !first.hasPassword && !(await reachable('127.0.0.1', PORT)));
  const noPassword = await app.raw('websocket.set', { enabled: true, external: false, port: PORT });
  check('cannot be turned on without a password', !noPassword.ok && /websocket_no_password/.test(noPassword.error.message));
  const short = await app.raw('websocket.setPassword', { password: 'abc' });
  check('a short password is refused', !short.ok && /websocket_short_password/.test(short.error.message));
  const { password } = await app.req('websocket.setPassword', {});
  check('a generated password is returned once', password?.length >= 20 && !(await app.req('websocket.get')).password);
  const on = await app.req('websocket.set', { enabled: true, external: false, port: PORT });
  check('turned on', on.listening && on.error === '', JSON.stringify(on));
  const lan = Object.values(networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal)?.address;
  check('only this PC can connect', (await reachable('127.0.0.1', PORT)) && !!lan && !(await reachable(lan, PORT)), lan ? 'LAN address refused' : 'no LAN address');

  const wrong = await controller('not-the-password');
  check('a wrong password is closed (4009)', !wrong.identified && wrong.closed === 4009, `${wrong.closed}`);
  const early = await controller('', { identify: false });
  early.ws.send(JSON.stringify({ op: 6, d: { requestType: 'GetSceneList', requestId: 'x' } }));
  await sleep(500);
  check('a request before signing in is closed (4007)', early.closed === 4007, `${early.closed}`);

  await app.req('scene.create', { name: 'alpha' });
  await app.req('scene.create', { name: 'beta' });
  const media = (await app.req('source.types')).types.find((t) => t.category === 'media').id;
  const sceneId = async (name) => (await app.req('scene.list')).scenes.find((s) => s.name === name).id;
  await app.req('source.create', { sceneId: await sceneId('beta'), type: media, name: 'clip', settings: {} });

  const c = await controller(password);
  check('signs in', c.identified);
  const version = await c.req('GetVersion');
  check('GetVersion', version.requestStatus.result && version.responseData.rpcVersion === 1);
  const list = await c.req('GetSceneList');
  check('GetSceneList', list.responseData.scenes.map((s) => s.sceneName).includes('alpha'), JSON.stringify(list.responseData.scenes.map((s) => s.sceneName)));
  await c.req('SetCurrentProgramScene', { sceneName: 'alpha' });
  await sleep(600);
  c.events.length = 0;
  const to = await c.req('SetCurrentProgramScene', { sceneName: 'beta' });
  await sleep(1500);
  const program = async () => {
    const s = await app.req('scene.list');
    return s.scenes.find((x) => x.id === s.currentSceneId).name;
  };
  check('SetCurrentProgramScene changes the program', to.requestStatus.result && (await program()) === 'beta', await program());
  check('and reports it', c.events.some((e) => e.eventType === 'CurrentProgramSceneChanged' && e.eventData.sceneName === 'beta'), JSON.stringify(c.events.map((e) => e.eventType)));

  const item = (await c.req('GetSceneItemId', { sceneName: 'beta', sourceName: 'clip' })).responseData?.sceneItemId;
  c.events.length = 0;
  await c.req('SetSceneItemEnabled', { sceneName: 'beta', sceneItemId: item, sceneItemEnabled: false });
  await sleep(800);
  const visible = (await app.req('source.list', { sceneId: await sceneId('beta') })).items[0].visible;
  await c.req('SetSceneItemTransform', { sceneName: 'beta', sceneItemId: item, sceneItemTransform: { positionX: 40, positionY: 30, scaleX: 0.5, scaleY: 0.5, cropLeft: 4 } });
  const moved = (await c.req('GetSceneItemTransform', { sceneName: 'beta', sceneItemId: item })).responseData.sceneItemTransform;
  check('moves, scales and crops a scene item', moved.positionX === 40 && moved.positionY === 30 && moved.scaleX === 0.5 && moved.cropLeft === 4, JSON.stringify(moved));
  check('hides a source and reports it', visible === false && c.events.some((e) => e.eventType === 'SceneItemEnableStateChanged' && !e.eventData.sceneItemEnabled), `${visible}`);

  const input = (await c.req('GetInputList')).responseData.inputs.find((i) => i.inputName === 'clip');
  c.events.length = 0;
  await c.req('SetInputMute', { inputName: input.inputName, inputMuted: true });
  await c.req('SetInputVolume', { inputName: input.inputName, inputVolumeDb: -20 });
  await sleep(800);
  const channel = (await app.req('audio.list')).channels.find((x) => x.name === 'clip');
  check('mutes and sets the volume', channel.muted === true && Math.abs(channel.volumeDb + 20) < 0.5, `${channel.muted} ${channel.volumeDb}`);
  check('a volume above +26 dB is refused', (await c.req('SetInputVolume', { inputName: 'clip', inputVolumeDb: 27 })).requestStatus.code === 402);

  c.events.length = 0;
  await c.req('StartRecord');
  await sleep(2500);
  const recording = (await c.req('GetRecordStatus')).responseData;
  await c.req('PauseRecord');
  await sleep(600);
  const paused = (await c.req('GetRecordStatus')).responseData;
  await c.req('ResumeRecord');
  await sleep(600);
  await c.req('StopRecord');
  await sleep(2500);
  const stopped = (await c.req('GetRecordStatus')).responseData;
  check('records, pauses, resumes and stops', recording.outputActive && paused.outputPaused && !stopped.outputActive, `${recording.outputActive} ${paused.outputPaused} ${stopped.outputActive}`);
  const states = c.events.filter((e) => e.eventType === 'RecordStateChanged').map((e) => e.eventData.outputState.replace('OBS_WEBSOCKET_OUTPUT_', ''));
  check('recording events', states.includes('STARTED') && states.includes('STOPPED'), states.join(' '));
  check('GetStreamStatus when idle', (await c.req('GetStreamStatus')).responseData.outputActive === false);
  check('StopStream when idle is refused (501)', (await c.req('StopStream')).requestStatus.code === 501);
  const key = await c.req('GetStreamServiceSettings');
  check('the stream settings answer holds no address or key', key.requestStatus.result && JSON.stringify(key.responseData.streamServiceSettings) === '{}');
  check('a missing field is named (300)', (await c.req('SetCurrentProgramScene', {})).requestStatus.code === 300);
  check('an unknown scene (600)', (await c.req('SetCurrentProgramScene', { sceneName: 'none' })).requestStatus.code === 600);
  const many = await Promise.all(Array.from({ length: 50 }, () => c.req('GetSceneList')));
  check('50 requests at once are all answered', many.every((r) => r.requestStatus.result));
  // ---- batches, statistics, transitions, custom events, virtual camera
  const ran = await c.batch([{ requestType: 'GetVersion' }, { requestType: 'Nope' }, { requestType: 'GetStats', requestId: 's' }]);
  check('a request batch is answered in order', ran.results?.map((r) => r.requestStatus.code).join() === '100,204,100', JSON.stringify(ran.results?.map((r) => r.requestStatus.code)));
  const halted = await c.batch([{ requestType: 'Nope' }, { requestType: 'GetVersion' }], true);
  check('haltOnFailure stops the batch', halted.results?.length === 1, `${halted.results?.length}`);
  const tooMany = await c.batch(Array.from({ length: 65 }, () => ({ requestType: 'GetVersion' })));
  check('a batch over 64 requests runs nothing and says so', tooMany.results?.length === 1 && tooMany.results[0].requestStatus.code === 402);
  check('a large custom event is refused', (await c.req('BroadcastCustomEvent', { eventData: { big: 'x'.repeat(5000) } })).requestStatus.code === 402);
  const burst = await Promise.all(Array.from({ length: 30 }, () => c.req('BroadcastCustomEvent', { eventData: { n: 1 } })));
  check('custom events are limited to 20 a second', burst.filter((r) => r.requestStatus.result).length === 20, `${burst.filter((r) => r.requestStatus.result).length}`);
  await sleep(1100);
  const stats = (await c.req('GetStats')).responseData;
  check('GetStats', stats.activeFps > 0 && stats.renderTotalFrames > 0 && stats.memoryUsage > 0, JSON.stringify(stats));
  const videoSettings = (await c.req('GetVideoSettings')).responseData;
  check('GetVideoSettings', videoSettings.baseWidth > 0 && videoSettings.fpsNumerator > 0, JSON.stringify(videoSettings));
  const transitions = (await c.req('GetSceneTransitionList')).responseData;
  const other = transitions.transitions.find((t) => t.transitionName !== transitions.currentSceneTransitionName && !t.transitionFixed);
  c.events.length = 0;
  const changedTo = await c.req('SetCurrentSceneTransition', { transitionName: other?.transitionName });
  await c.req('SetCurrentSceneTransitionDuration', { transitionDuration: 700 });
  await sleep(900);
  const current = (await c.req('GetCurrentSceneTransition')).responseData;
  check('changes the transition and its duration', changedTo.requestStatus.result && current.transitionName === other?.transitionName && current.transitionDuration === 700, JSON.stringify(current));
  check('and reports both', ['CurrentSceneTransitionChanged', 'CurrentSceneTransitionDurationChanged'].every((n) => c.events.some((e) => e.eventType === n)), JSON.stringify(c.events.map((e) => e.eventType)));
  check('an unknown transition (600)', (await c.req('SetCurrentSceneTransition', { transitionName: 'none' })).requestStatus.code === 600);
  c.events.length = 0;
  await c.req('BroadcastCustomEvent', { eventData: { hello: 'world' } });
  await sleep(500);
  check('a custom event reaches controllers', c.events.some((e) => e.eventType === 'CustomEvent' && e.eventData.hello === 'world'));
  c.events.length = 0;
  const camera = await c.req('StartVirtualCam');
  await sleep(900);
  const on2 = (await c.req('GetVirtualCamStatus')).responseData.outputActive;
  await c.req('StopVirtualCam');
  await sleep(900);
  const off2 = (await c.req('GetVirtualCamStatus')).responseData.outputActive;
  const cameraEvents = c.events.filter((e) => e.eventType === 'VirtualcamStateChanged').map((e) => e.eventData.outputActive);
  check('starts and stops the virtual camera and reports it', camera.requestStatus.result && on2 === true && off2 === false && cameraEvents.join() === 'true,false', `${camera.requestStatus.code} ${on2} ${off2} ${cameraEvents}`);
  c.ws.close();

  const file = readFileSync(`${data}/settings/websocket.json`, 'utf8');
  const log = readFileSync(`${data}/logs/desktop.log`, 'utf8');
  check('the password is in neither the settings file nor the log', !file.includes(password) && !log.includes(password));

  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
  check('nothing listens after closing', !(await reachable('127.0.0.1', PORT)));
  app = await launch(data);
  await sleep(1000);
  const again = await controller(password);
  check('on again after a restart, same password', again.identified);
  again.ws.close();

  // another program (or instance) already has the port
  await app.req('websocket.set', { enabled: false, external: false, port: PORT });
  blocker = createServer().listen(PORT, '127.0.0.1');
  await sleep(300);
  const busy = await app.req('websocket.set', { enabled: true, external: false, port: PORT });
  check('a used port is reported, not shared', !busy.listening && busy.error === 'port_in_use', JSON.stringify(busy));
  blocker.close();
  await sleep(300);
  await app.req('websocket.set', { enabled: true, external: false, port: PORT });
  for (let i = 0; i < 5; i++) await controller('guess');
  const locked = await controller(password);
  check('after 5 wrong passwords new connections are refused for a while', !locked.identified);
  await app.quit();
  check('closes normally again', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  blocker?.close();
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  if (!fail) rmSync(`${data}/recordings`, { recursive: true, force: true }); // test video this run made
  console.log(`WEBSOCKET passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
