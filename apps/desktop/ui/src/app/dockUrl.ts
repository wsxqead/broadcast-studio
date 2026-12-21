/** Phase 16: small, pure helpers for the browser dock / Browser Source address fields. */

/** Trims, drops zero-width characters and adds https:// when no scheme was typed ("chat.example.com/x"). */
export function normalizeDockUrl(raw: string): string {
  const s = raw.replace(/[\u200b-\u200d\ufeff]/g, '').trim();
  if (s === '' || s === 'https://' || s === 'http://') return s;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^/]*:\d+(\/|$)/.test(s)) return s; // other schemes stay (the host rejects them)
  return `https://${s.replace(/^\/+/, '')}`;
}

/** scheme://host[:port] of a valid address, otherwise ''. Never the path or query (they can hold secrets). */
export function urlOrigin(url: string): string {
  const m = /^(https?):\/\/([^\s/?#@]+)/i.exec(url.trim());
  return m ? `${m[1].toLowerCase()}://${m[2].toLowerCase()}` : '';
}

const SECRET_KEY = /(^|[?&#])(token|key|secret|auth|password|pass|pwd|sig|signature|code|access_token|apikey|api_key)=/i;

/** Hints for an address that is valid but worth a warning. */
export function dockUrlWarnings(url: string): ('insecure' | 'secret')[] {
  const out: ('insecure' | 'secret')[] = [];
  if (/^http:\/\//i.test(url.trim())) out.push('insecure');
  if (SECRET_KEY.test(url.trim())) out.push('secret');
  return out;
}

/** Key suffix of the guidance for a dock error code (docks.fix.<suffix>). */
export function dockErrorFix(error: string): 'address' | 'network' | 'cert' | 'http' | 'restart' | 'runtime' {
  if (error.startsWith('http_')) return 'http';
  switch (error) {
    case 'host_not_found':
      return 'address';
    case 'cannot_connect':
    case 'timeout':
    case 'disconnected':
      return 'network';
    case 'certificate':
      return 'cert';
    case 'environment':
    case 'runtime_too_old':
      return 'runtime';
    default:
      return 'restart';
  }
}
