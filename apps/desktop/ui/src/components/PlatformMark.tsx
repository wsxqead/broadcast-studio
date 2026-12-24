/**
 * Identifies a streaming platform next to a channel or a choice.
 *
 * An official logo is shown only when its file is in assets/platforms/<adapter id>.svg (or .png), added after its
 * terms of use were checked and recorded there (README.md). Without one the platform gets a plain two-letter tag:
 * no logo is redrawn. Custom RTMP has this program's own broadcast icon. Files are bundled; nothing is fetched.
 */
const FILES = import.meta.glob<string>('../assets/platforms/*.{svg,png}', { eager: true, query: '?url', import: 'default' });
const LOGOS = new Map(Object.entries(FILES).map(([path, url]) => [path.replace(/^.*\/|\.(svg|png)$/g, ''), url]));
const TAGS: Record<string, string> = { flextv: 'FT', youtube: 'YT', chzzk: 'CZ', soop: 'SP', twitch: 'TW' };

export function PlatformMark({ adapter, size = 'md' }: { adapter: string; size?: 'sm' | 'md' }) {
  const logo = LOGOS.get(adapter);
  return (
    <span className={`platform-mark platform-mark--${size}`} data-platform={adapter} aria-hidden="true">
      {logo ? (
        <img src={logo} alt="" />
      ) : TAGS[adapter] ? (
        TAGS[adapter]
      ) : (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <circle cx="8" cy="8" r="1.5" fill="currentColor" stroke="none" />
          <path d="M5 11a4.2 4.2 0 0 1 0-6M11 5a4.2 4.2 0 0 1 0 6M3 13.2a7.4 7.4 0 0 1 0-10.4M13 2.8a7.4 7.4 0 0 1 0 10.4" />
        </svg>
      )}
    </span>
  );
}
