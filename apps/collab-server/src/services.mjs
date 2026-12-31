// Starts and stops the two programs the server relies on. Only processes started here are stopped.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const loopbackOnly = (ip) => ip === '127.0.0.1' || ip === '::1';

export function livekitYaml(cfg) {
  const local = loopbackOnly(cfg.livekit.nodeIp);
  return [
    `port: ${cfg.livekit.port}`,
    ...(cfg.livekit.metricsPort ? [`prometheus_port: ${cfg.livekit.metricsPort}`] : []),
    `bind_addresses: ["${cfg.bind}"]`,
    'rtc:',
    `  tcp_port: ${cfg.livekit.tcpPort}`,
    `  udp_port: ${cfg.livekit.udpPort}`,
    `  node_ip: ${cfg.livekit.nodeIp}`,
    '  use_external_ip: false',
    `  enable_loopback_candidate: ${local}`,
    'room:',
    '  auto_create: false',
    'logging:',
    '  level: warn',
    'keys:',
    `  "${cfg.secrets.apiKey}": "${cfg.secrets.apiSecret}"`,
    '',
  ].join('\n');
}

export function mediamtxYaml(cfg) {
  const b = cfg.bind;
  return [
    'logLevel: warn',
    'logDestinations: [stdout]',
    'api: true',
    `apiAddress: 127.0.0.1:${cfg.relay.apiPort}`,
    'metrics: false',
    'pprof: false',
    'playback: false',
    'rtsp: false',
    'hls: false',
    'moq: false',
    'rtmp: true',
    'rtmpEncryption: "no"',
    `rtmpAddress: ${b}:${cfg.relay.rtmpPort}`,
    'srt: true',
    `srtAddress: ${b}:${cfg.relay.srtPort}`,
    'webrtc: true',
    `webrtcAddress: ${b}:${cfg.relay.whipPort}`,
    // Media on every address of this computer: a sender's WebRTC stack does not offer 127.0.0.1. Who may send
    // is decided at the WHIP address above (bound to `bind`) and by the password.
    `webrtcLocalUDPAddress: :${cfg.relay.whipUdpPort}`,
    'webrtcIPsFromInterfaces: true',
    `webrtcAdditionalHosts: ["${cfg.relay.publicHost}"]`,
    'authMethod: http',
    `authHTTPAddress: http://127.0.0.1:${cfg.port}/internal/mtx-auth`,
    'paths:',
    '  all_others:',
    '',
  ].join('\n');
}

async function waitFor(url, ms = 15000) {
  for (let t = 0; t < ms; t += 250) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(1000) });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error(`no answer from ${url}`);
}

export async function startServices(cfg, onExit = () => undefined) {
  const started = [];
  const stop = () => {
    for (const p of started.splice(0)) p.kill();
  };
  const run = async (name, exe, args, ready) => {
    if (!existsSync(exe)) throw new Error(`${name}: program not found: ${exe}`);
    const out = openSync(join(cfg.data, `${name}.log`), 'a');
    const p = spawn(exe, args, { cwd: cfg.data, stdio: ['ignore', out, out], windowsHide: true });
    started.push(p);
    let early;
    p.on('exit', (code) => {
      early = code ?? 'killed';
      if (started.includes(p)) onExit(name, early);
    });
    await waitFor(ready);
    if (early !== undefined) throw new Error(`${name} stopped at once (${early}); see ${join(cfg.data, `${name}.log`)}`);
  };
  // A port already in use would let an old server answer for the new one.
  const taken = async (url) => fetch(url, { signal: AbortSignal.timeout(500) }).then(() => true, () => false);
  mkdirSync(cfg.data, { recursive: true });
  try {
    if (cfg.livekit.managed) {
      if (await taken(cfg.livekit.url)) throw new Error(`livekit: port ${cfg.livekit.port} is already in use`);
      writeFileSync(join(cfg.data, 'livekit.yaml'), livekitYaml(cfg));
      await run('livekit', cfg.livekit.exe, ['--config', join(cfg.data, 'livekit.yaml')], cfg.livekit.url);
    }
  } catch (e) {
    stop();
    throw e;
  }
  // The relay only serves outside programs: when it cannot start (usually one of its ports is taken), calls
  // still work, so the server goes on without it and says so.
  if (cfg.relay.enabled) {
    const before = started.length;
    try {
      if (await taken(`http://127.0.0.1:${cfg.relay.apiPort}`)) throw new Error(`relay: port ${cfg.relay.apiPort} is already in use`);
      writeFileSync(join(cfg.data, 'mediamtx.yml'), mediamtxYaml(cfg));
      await run('mediamtx', cfg.relay.exe, [join(cfg.data, 'mediamtx.yml')], `http://127.0.0.1:${cfg.relay.apiPort}/v3/paths/list`);
    } catch (e) {
      for (const p of started.splice(before)) p.kill();
      cfg.relay.enabled = false;
      console.error(`relay off: ${e.message}`);
    }
  }
  return { stop, pids: started.map((p) => p.pid) };
}
