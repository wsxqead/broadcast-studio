import { useRef, useState } from 'react';
import { useApp } from '../app/context';
import { formatDb } from '../app/format';
import { useT } from '../i18n';
import type { AudioChannel } from '../protocol/types';
import { useLevel } from '../state/levels';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Meter } from './ui/Meter';
import { Panel } from './ui/Panel';

const SLIDER_MIN_DB = -60; // the bottom of the slider means silence (-inf)

function Channel({ ch }: { ch: AudioChannel }) {
  const { run } = useApp();
  const t = useT();
  const level = useLevel(ch.id);
  // While dragging, show the local value; otherwise always the engine value.
  const [draft, setDraft] = useState<number | null>(null);
  const sending = useRef(false);
  const queued = useRef<number | null>(null);

  const send = (db: number) => {
    // One request in flight at a time; the latest value wins (no flood, no
    // await inside a loop).
    if (sending.current) {
      queued.current = db;
      return;
    }
    sending.current = true;
    const target = db <= SLIDER_MIN_DB ? -96 : db;
    void run('audio.setVolume', { id: ch.id, volumeDb: target }).finally(() => {
      sending.current = false;
      const next = queued.current;
      queued.current = null;
      if (next !== null) send(next);
    });
  };

  const engineDb = Math.max(SLIDER_MIN_DB, ch.volumeDb);
  const value = draft ?? engineDb;
  return (
    <div className="mixer__channel">
      <div className="mixer__head">
        <span className="mixer__name">{ch.name}</span>
        {!ch.active && <Badge>{t('audio.inactive')}</Badge>}
        {ch.muted && <Badge tone="danger">{t('audio.muted')}</Badge>}
        <span className="grow" />
        <span className="small mono muted">{formatDb(ch.volumeDb)}</span>
      </div>
      <Meter magnitudeDb={level.magnitudeL} peakDb={level.peakL} label={`${ch.name} L`} />
      <Meter magnitudeDb={level.magnitudeR} peakDb={level.peakR} label={`${ch.name} R`} />
      <div className="mixer__controls">
        <input
          className="ui-slider"
          type="range"
          min={SLIDER_MIN_DB}
          max={0}
          step={0.5}
          value={value}
          aria-label={`${ch.name} ${t('audio.volume')}`}
          onChange={(e) => {
            const db = Number(e.target.value);
            setDraft(db);
            send(db);
          }}
          onPointerUp={() => setDraft(null)}
          onBlur={() => setDraft(null)}
        />
        <Button small variant={ch.muted ? 'danger' : 'default'} onClick={() => void run('audio.setMuted', { id: ch.id, muted: !ch.muted })}>
          {ch.muted ? t('audio.unmute') : t('audio.mute')}
        </Button>
      </div>
    </div>
  );
}

export function AudioMixer() {
  const { state } = useApp();
  const t = useT();
  return (
    <Panel title={t('audio.title')} className="area-mixer">
      <div className="mixer">
        {state.audio.map((ch) => (
          <Channel key={ch.id} ch={ch} />
        ))}
      </div>
      <div className="small muted mixer__devices">{t('audio.devices')}</div>
    </Panel>
  );
}
