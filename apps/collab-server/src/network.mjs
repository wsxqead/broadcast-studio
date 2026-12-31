// Which address of this computer participants are told to reach. A VPN or a virtual machine's adapter is often
// listed first; offering it makes links and media that nobody else can use.
import { networkInterfaces } from 'node:os';

const VIRTUAL = /vpn|vethernet|virtualbox|vmware|hyper-v|wsl|docker|tap|tun\b|wintun|wireguard|tailscale|zerotier|hamachi|radmin|loopback|bluetooth|npcap|ppp|virtual|ncp/i;

export const isIPv4 = (s) => /^(\d{1,3}\.){3}\d{1,3}$/.test(s) && s.split('.').every((n) => Number(n) < 256);

/** 'private' (home or office), 'shared' (carrier NAT, also some VPNs), 'local' or 'public'. */
export function addressKind(ip) {
  const [a, b] = ip.split('.').map(Number);
  if (a === 127 || (a === 169 && b === 254) || a === 0) return 'local';
  if (a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168)) return 'private';
  if (a === 100 && b >= 64 && b < 128) return 'shared';
  return 'public';
}

/** IPv4 addresses of this computer, the likeliest to be reachable first. */
export function listAddresses(all = networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(all)) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
      // No hardware address, or a single-host mask: a tunnel rather than a network card.
      const virtual = VIRTUAL.test(name) || a.mac === '00:00:00:00:00:00' || a.netmask === '255.255.255.255';
      const kind = addressKind(a.address);
      const score = (virtual ? 0 : 100) + (kind === 'private' ? 10 : kind === 'public' ? 8 : 0) + (a.address.startsWith('192.168.') ? 2 : 0);
      out.push({ name, address: a.address, virtual, kind, score });
    }
  }
  return out.sort((x, y) => y.score - x.score).map(({ score, ...rest }) => rest);
}

export const bestAddress = (list = listAddresses()) => list[0]?.address ?? '127.0.0.1';
