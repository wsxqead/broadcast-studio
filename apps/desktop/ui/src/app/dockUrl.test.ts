import { describe, expect, it } from 'vitest';
import { dockErrorFix, dockUrlWarnings, normalizeDockUrl, urlOrigin } from './dockUrl';

describe('dockUrl', () => {
  it('normalizes typed addresses', () => {
    expect(normalizeDockUrl('  chat.example.com/room ')).toBe('https://chat.example.com/room');
    expect(normalizeDockUrl('https://a.example/x')).toBe('https://a.example/x');
    expect(normalizeDockUrl('localhost:8080/w')).toBe('https://localhost:8080/w');
    expect(normalizeDockUrl('javascript:alert(1)')).toBe('javascript:alert(1)');
    expect(normalizeDockUrl('https://')).toBe('https://');
    expect(normalizeDockUrl('')).toBe('');
  });
  it('shows only the origin', () => {
    expect(urlOrigin('https://Chat.Example.com:8443/room?token=abc')).toBe('https://chat.example.com:8443');
    expect(urlOrigin('file:///c:/x')).toBe('');
  });
  it('warns about http and secret-looking queries', () => {
    expect(dockUrlWarnings('http://a.example/x?token=1')).toEqual(['insecure', 'secret']);
    expect(dockUrlWarnings('https://a.example/x?theme=dark')).toEqual([]);
  });
  it('maps errors to guidance', () => {
    expect(dockErrorFix('http_404')).toBe('http');
    expect(dockErrorFix('host_not_found')).toBe('address');
    expect(dockErrorFix('browser_exited')).toBe('restart');
  });
});
