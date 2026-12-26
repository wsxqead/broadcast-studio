/**
 * Frame rates and color names of a profile (ADV-02, ADV-03). The host validates
 * the same values (video_rules.cpp).
 */
export const COMMON_FPS: { label: string; fps: number; den: number }[] = [
  { label: '10', fps: 10, den: 1 },
  { label: '20', fps: 20, den: 1 },
  { label: '23.976', fps: 24000, den: 1001 },
  { label: '24', fps: 24, den: 1 },
  { label: '25', fps: 25, den: 1 },
  { label: '29.97', fps: 30000, den: 1001 },
  { label: '30', fps: 30, den: 1 },
  { label: '48', fps: 48, den: 1 },
  { label: '50', fps: 50, den: 1 },
  { label: '59.94', fps: 60000, den: 1001 },
  { label: '60', fps: 60, den: 1 },
  { label: '120', fps: 120, den: 1 },
  { label: '144', fps: 144, den: 1 },
];

export const COLOR_FORMATS = ['NV12', 'I420', 'I444', 'P010', 'I010', 'P216', 'P416', 'BGRA'] as const;
export const COLOR_SPACES = ['sRGB', '709', '601', '2100PQ', '2100HLG'] as const;
export const DEEP_FORMATS: readonly string[] = ['P010', 'I010', 'P216', 'P416'];
export const HDR_SPACES: readonly string[] = ['2100PQ', '2100HLG'];

export const effectiveFps = (fps: number, den = 1): number => Math.round((fps / Math.max(1, den)) * 1000) / 1000;

/** "60", "29.97" */
export const formatFps = (rate: number): string => String(Math.round(rate * 100) / 100);

/** The same rule as the host (platform_adapters::protocol_of): a playlist name in an http address is HLS. */
export function protocolOf(server: string): 'rtmp' | 'srt' | 'rist' | 'hls' | 'whip' {
  const s = server.toLowerCase();
  if (s.startsWith('srt://')) return 'srt';
  if (s.startsWith('rist://')) return 'rist';
  if (!s.startsWith('http')) return 'rtmp';
  return s.includes('.m3u8') ? 'hls' : 'whip';
}
