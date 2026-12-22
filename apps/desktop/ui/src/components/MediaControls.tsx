import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { useT } from '../i18n';
import type { MediaInfo } from '../protocol/types';
import { Button } from './ui/Button';

const POLL_MS = 500;

function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Playback controls of the selected media file or slideshow (WP2). Shown only
 * for sources libobs reports as controllable; the state is polled while shown.
 */
export function MediaControls({ sourceId }: { sourceId: string }) {
  const { bridge, run } = useApp();
  const t = useT();
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const [seek, setSeek] = useState<number | null>(null);

  const read = useCallback(
    () =>
      bridge
        .request<MediaInfo>('source.media', { sourceId })
        .then((r) => {
          setInfo(r);
          return r;
        })
        .catch(() => null),
    [bridge, sourceId],
  );

  useEffect(() => {
    let timer: number | undefined;
    let alive = true;
    void read().then((r) => {
      if (alive && r?.controllable) timer = window.setInterval(() => void read(), POLL_MS);
    });
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [read]);

  if (!info?.controllable) return null;
  const send = (action: string, timeMs?: number) => void run('source.mediaControl', { sourceId, action, ...(timeMs === undefined ? {} : { timeMs }) });
  const playing = info.state === 'playing';
  const slides = info.durationMs <= 0; // a slideshow has no timeline
  return (
    <div className="media-controls small" data-testid="media-controls" data-state={info.state}>
      <Button small data-testid="media-play" onClick={() => send('playPause')}>
        {playing ? t('media.pause') : t('media.play')}
      </Button>
      <Button small onClick={() => send('restart')}>
        {t('media.restart')}
      </Button>
      <Button small onClick={() => send('stop')}>
        {t('media.stop')}
      </Button>
      {slides ? (
        <>
          <Button small onClick={() => send('previous')}>
            {t('media.previous')}
          </Button>
          <Button small onClick={() => send('next')}>
            {t('media.next')}
          </Button>
        </>
      ) : (
        <>
          <input
            type="range"
            className="grow"
            aria-label={t('media.position')}
            min={0}
            max={info.durationMs}
            value={seek ?? info.timeMs}
            onChange={(e) => setSeek(Number(e.target.value))}
            onPointerUp={() => {
              if (seek !== null) send('seek', seek);
              setSeek(null);
            }}
            onKeyUp={() => {
              if (seek !== null) send('seek', seek);
              setSeek(null);
            }}
          />
          <span className="muted">
            {clock(seek ?? info.timeMs)} / {clock(info.durationMs)}
          </span>
        </>
      )}
    </div>
  );
}
