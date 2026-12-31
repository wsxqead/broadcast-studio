// Starts and stops the two programs the server relies on. Only processes started here are stopped.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listAddresses } from './network.mjs';

const loopbackOnly = (ip) => ip === '127.0.0.1' || ip === '::1';

export function livekitYaml(cfg) {
  const local = loopbackOnly(cfg.livekit.nodeIp);
  const ext = cfg.external?.active ? cfg.external : null;
  // TLS paths are YAML strings: forward slashes, quoted.
  const file = (p) => JSON.stringify(String(p).replaceAll('\\', '/'));
  const turn = !ext?.turn ? [] : [
    'turn:',
    '  enabled: true',
    `  domain: ${ext.host}`,
    `  udp_port: ${ext.turnUdpPort}`,
    ...(ext.turnTlsPort ? [`  tls_port: ${ext.turnTlsPort}`, `  cert_file: ${file(ext.cert)}`, `  key_file: ${file(ext.key)}`] : []),
    `  relay_range_start: ${ext.relayPortStart}`,
    `  relay_range_end: ${ext.relayPortEnd}`,
    // LiveKit relays to no private address by default. Only this computer's own addresses (the ones media is
    // offered on) are opened, so a participant behind TURN reaches the call and no other device in the network.
    '  allow_restricted_peer_cidrs:',
    ...[...new Set([ext.lanIp, ...listAddresses().map((x) => x.address)])].map((ip) => `    - ${ip}/32`),
  ];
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
    // The chosen address leads, and this computer's other addresses are offered with it: the host's own page has
    // no camera permission and may only be able to send from the adapter the system routes by (often a VPN's),
    // which cannot reach another adapter's address.
    ...(local ? [] : ['  advertise_internal_ip: true']),
    ...turn,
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
  const ext = cfg.external?.active ? cfg.external : null;
  // With the external door: SRT on the network card (with encryption), WHIP through the HTTPS port, and RTMP,
  // which cannot be encrypted, on this computer only.
  const hosts = ext ? [...new Set([ext.lanIp, ext.publicIp].filter(Boolean))] : [cfg.relay.publicHost];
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
    `srtAddress: ${ext ? ext.lanIp : b}:${cfg.relay.srtPort}`,
    'webrtc: true',
    `webrtcAddress: ${b}:${cfg.relay.whipPort}`,
    // Media on every address of this computer: a sender's WebRTC stack does not offer 127.0.0.1. Who may send
    // is decided at the WHIP address above (bound to `bind`) and by the password.
    `webrtcLocalUDPAddress: :${cfg.relay.whipUdpPort}`,
    `webrtcIPsFromInterfaces: ${!ext}`,
    `webrtcAdditionalHosts: ${JSON.stringify(hosts)}`,
    'authMethod: http',
    `authHTTPAddress: http://127.0.0.1:${cfg.port}/internal/mtx-auth`,
    'paths:',
    '  all_others:',
    ...(ext ? [`    srtPublishPassphrase: ${cfg.secrets.srtPassphrase}`] : []),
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
