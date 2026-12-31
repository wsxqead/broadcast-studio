// Settings of the co-broadcast server. Everything an external deployment would change lives here:
// bind address, public URLs, ports, limits and where the LiveKit / MediaMTX programs are.
// Secrets are generated on first run into <data>/secrets.json, never into the repository.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { readCertificate } from './external.mjs';
import { bestAddress, isIPv4, listAddresses } from './network.mjs';

export const DEFAULTS = {
  // HTTP API and web pages
  bind: '127.0.0.1',
  port: 7890,
  publicUrl: '', // empty: http://<bind>:<port>. An external deployment sets its https URL.
  // LiveKit (SFU + TURN)
  livekit: {
    exe: 'C:/bsdev/devtools/livekit/v1.14.1/livekit-server.exe',
    managed: true, // false: an already running server is used
    port: 7880,
    tcpPort: 7881,
    udpPort: 7882,
    // The address media is offered on. Empty: this computer's own network address. A page without camera
    // permission (the host's call page, the broadcast sources) cannot reach a 127.0.0.1 candidate. Joining
    // still needs the signal port, which listens on `bind` only.
    nodeIp: '',
    url: '', // server-to-server; empty: http://127.0.0.1:<port>
    publicWsUrl: '', // what browsers connect to; empty: ws://<nodeIp>:<port>
    metricsPort: 0, // Prometheus counters on this port (measurements); 0 = off
  },
  // Relay for external programs (SRT / RTMP / WHIP in, SRT out to the host)
  relay: {
    exe: 'C:/bsdev/devtools/mediamtx/v1.22.1/mediamtx.exe',
    enabled: true,
    srtPort: 8890,
    rtmpPort: 1936,
    whipPort: 8889,
    whipUdpPort: 8189,
    apiPort: 9998,
    publicHost: '', // empty: <bind>
  },
  // Participants outside this computer (external.mjs). Needs a certificate the participants' devices trust.
  external: {
    enabled: false,
    host: '', // the name in the certificate and in invite links
    port: 7443,
    cert: '', // PEM file with the whole chain
    key: '', // PEM file
    lanIp: '', // empty: the likeliest network card, not a VPN or virtual adapter
    publicIp: '', // the router's internet address; empty: participants in the same network only
    turn: true, // LiveKit's own TURN server, for participants whose network blocks direct media
    turnUdpPort: 3478,
    turnTlsPort: 443, // 0: off. LiveKit always tells browsers port 443: forward it here when this differs
    relayPortStart: 30000,
    relayPortEnd: 30100,
  },
  limits: {
    defaultParticipants: 4, // host included; a room may ask for another number
    maxParticipants: 16,
    maxRooms: 8,
    tokenSeconds: 600,
    inviteHours: 12,
  },
};

function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over ?? {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && typeof base[k] === 'object' ? merge(base[k], v) : v;
  }
  return out;
}

const token = (n = 24) => randomBytes(n).toString('base64url');

export function loadConfig(dataDir, overrides = {}) {
  const data = resolve(dataDir);
  mkdirSync(data, { recursive: true });
  const file = join(data, 'config.json');
  const fromFile = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const cfg = merge(merge(DEFAULTS, fromFile), overrides);
  const secretsFile = join(data, 'secrets.json');
  let secrets = existsSync(secretsFile) ? JSON.parse(readFileSync(secretsFile, 'utf8')) : null;
  if (!secrets) {
    secrets = { apiKey: `API${token(9)}`, apiSecret: token(36), hostKey: token(24) };
    writeFileSync(secretsFile, `${JSON.stringify(secrets, null, 2)}\n`, { mode: 0o600 });
  }
  if (!secrets.srtPassphrase || !secrets.relayApiPass) {
    secrets.srtPassphrase ||= token(24);
    secrets.relayApiPass ||= token(24);
    writeFileSync(secretsFile, `${JSON.stringify(secrets, null, 2)}\n`, { mode: 0o600 });
  }
  // What a program that starts this server passes in the environment (never written to disk here):
  // where the bundled programs are, or an external LiveKit server and its API key to use instead.
  const env = process.env;
  if (env.ONFRAME_LIVEKIT_EXE) cfg.livekit.exe = env.ONFRAME_LIVEKIT_EXE;
  if (env.ONFRAME_MEDIAMTX_EXE) cfg.relay.exe = env.ONFRAME_MEDIAMTX_EXE;
  if (env.ONFRAME_LIVEKIT_URL) {
    const ws = new URL(env.ONFRAME_LIVEKIT_URL);
    if (ws.protocol !== 'wss:' && ws.protocol !== 'ws:') throw new Error('ONFRAME_LIVEKIT_URL must be ws:// or wss://');
    if (!env.ONFRAME_LIVEKIT_API_KEY || !env.ONFRAME_LIVEKIT_API_SECRET) throw new Error('an external LiveKit needs its API key and secret');
    cfg.livekit.managed = false;
    cfg.livekit.publicWsUrl = ws.href.replace(/\/$/, '');
    cfg.livekit.url = cfg.livekit.publicWsUrl.replace(/^ws/, 'http');
    secrets = { ...secrets, apiKey: env.ONFRAME_LIVEKIT_API_KEY, apiSecret: env.ONFRAME_LIVEKIT_API_SECRET };
  }
  if (env.ONFRAME_EXTERNAL) cfg.external = merge(cfg.external, JSON.parse(env.ONFRAME_EXTERNAL));
  cfg.data = data;
  cfg.secrets = secrets;
  prepareExternal(cfg);
  cfg.livekit.url ||= `http://127.0.0.1:${cfg.livekit.port}`;
  if (cfg.external.active) useExternal(cfg);
  else useLocal(cfg);
  return cfg;
}

/** Decides whether the external door can be opened; when it cannot, the server stays local and says why. */
function prepareExternal(cfg) {
  const ext = cfg.external;
  ext.active = false;
  ext.problems = [];
  ext.warnings = [];
  if (!ext.enabled) return;
  const read = readCertificate(ext);
  ext.problems = read.problems;
  const own = listAddresses();
  if (ext.lanIp && ext.lanIp !== '127.0.0.1' && !own.some((a) => a.address === ext.lanIp)) ext.problems.push('lan_ip');
  if (ext.publicIp && !isIPv4(ext.publicIp)) ext.problems.push('public_ip');
  if (ext.problems.length) return;
  ext.lanIp ||= bestAddress(own);
  ext.pem = read.pem;
  ext.certExpires = read.expires;
  // LiveKit offers TURN over TLS only for a domain name (with a dot), not for a bare or numeric address.
  if (!ext.host.includes('.') || isIPv4(ext.host)) ext.turnTlsPort = 0;
  ext.active = true;
}

/** Addresses without the external door: as configured, on this computer by default. */
export function useLocal(cfg) {
  const before = cfg.asConfigured ?? (cfg.asConfigured = { publicUrl: cfg.publicUrl, nodeIp: cfg.livekit.nodeIp, publicWsUrl: cfg.livekit.publicWsUrl, publicHost: cfg.relay.publicHost });
  cfg.publicUrl = before.publicUrl || `http://${cfg.bind}:${cfg.port}`;
  cfg.livekit.nodeIp = before.nodeIp || bestAddress();
  cfg.livekit.publicWsUrl = before.publicWsUrl || `ws://${cfg.bind === '0.0.0.0' ? cfg.livekit.nodeIp : cfg.bind}:${cfg.livekit.port}`;
  cfg.relay.publicHost = before.publicHost || cfg.bind;
  cfg.localUrl = cfg.publicUrl;
  cfg.livekit.hostWsUrl = cfg.livekit.publicWsUrl;
}

/** Guests get the public addresses; the host and the program's own sources stay on this computer. */
function useExternal(cfg) {
  useLocal(cfg);
  const ext = cfg.external;
  const hostPort = ext.port === 443 ? ext.host : `${ext.host}:${ext.port}`;
  cfg.publicUrl = `https://${hostPort}`;
  cfg.livekit.nodeIp = ext.publicIp || ext.lanIp;
  if (cfg.livekit.managed) cfg.livekit.publicWsUrl = `wss://${hostPort}`;
  cfg.relay.publicHost = ext.publicIp || ext.lanIp;
}
