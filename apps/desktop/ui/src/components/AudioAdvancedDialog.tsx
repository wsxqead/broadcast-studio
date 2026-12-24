import { useState } from 'react';
import { useApp } from '../app/context';
import { useT } from '../i18n';
import { AUDIO_TRACKS, SYNC_OFFSET_MAX_MS, SYNC_OFFSET_MIN_MS, type AudioChannel } from '../protocol/types';
import { channelLabel } from './AudioMixer';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

/** Track list of a channel as a set of numbers (1-6). */
export function trackSet(ch: Pick<AudioChannel, 'tracks'>): Set<number> {
  return new Set(ch.tracks.map((t) => t.track));
}

/** The track list with `track` switched on or off, sorted (protocol form). */
export function toggleTrack(ch: Pick<AudioChannel, 'tracks'>, track: number, on: boolean): { track: number }[] {
  const s = trackSet(ch);
  if (on) s.add(track);
  else s.delete(track);
  return [...s].sort((a, b) => a - b).map((n) => ({ track: n }));
}

/** "L 30% · R 70%" style label of a balance value (0 = left, 1 = right). */
export function balanceLabel(balance: number): string {
  const r = Math.round(balance * 100);
  if (r === 50) return 'C';
  return `L${100 - r} R${r}`;
}

/** Sync offset input: integer milliseconds in the libobs range, or null. */
export function parseSyncOffset(raw: string): number | null {
  if (raw.trim() === '') return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < SYNC_OFFSET_MIN_MS || n > SYNC_OFFSET_MAX_MS) return null;
  return n;
}

/** Volume as a percentage of unity gain, as OBS shows it. */
export function volumePercent(db: number): number {
  return db <= -96 ? 0 : Math.round(10 ** (db / 20) * 100);
}

function GainInput({ ch }: { ch: AudioChannel }) {
  const { actions } = useApp();
  const t = useT();
  const [draft, setDraft] = useState<string | null>(null);
  const apply = () => {
    if (draft === null) return;
    const v = Number(draft);
    if (draft.trim() !== '' && Number.isFinite(v)) void actions.audioSetVolume(ch.id, Math.min(26, Math.max(-96, v)));
    setDraft(null);
  };
  return (
    <>
      <input
        type="number"
        className="ui-input adv-audio__sync"
        min={-96}
        max={26}
        step={0.5}
        data-testid="adv-gain"
        value={draft ?? String(Math.round(ch.volumeDb * 10) / 10)}
        aria-label={t('audio.adv.gain')}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={apply}
        onKeyDown={(e) => e.key === 'Enter' && apply()}
      />{' '}
      <span className="mono muted">{volumePercent(ch.volumeDb)}%</span>
    </>
  );
}

export type MonitorMode = 'off' | 'only' | 'both';

/** libobs has no separate "monitor only": it is monitoring with no output track. */
export function monitorMode(ch: Pick<AudioChannel, 'monitoring' | 'tracks'>): MonitorMode {
  return !ch.monitoring ? 'off' : ch.tracks.length === 0 ? 'only' : 'both';
}

export function monitorParams(mode: MonitorMode, ch: Pick<AudioChannel, 'tracks'>): Record<string, unknown> {
  if (mode === 'only') return { monitoring: true, tracks: [] };
  const tracks = ch.tracks.length ? ch.tracks.map((t) => ({ track: t.track })) : [{ track: 1 }];
  return { monitoring: mode === 'both', tracks };
}

function SyncInput({ ch }: { ch: AudioChannel }) {
  const { run } = useApp();
  const t = useT();
  const [draft, setDraft] = useState<string | null>(null);
  const apply = () => {
    if (draft === null) return;
    const v = parseSyncOffset(draft);
    if (v !== null && v !== ch.syncOffsetMs) void run('audio.setAdvanced', { id: ch.id, syncOffsetMs: v });
    setDraft(null);
  };
  const bad = draft !== null && parseSyncOffset(draft) === null;
  return (
    <input
      type="number"
      className={`ui-input adv-audio__sync${bad ? ' ui-input--invalid' : ''}`}
      min={SYNC_OFFSET_MIN_MS}
      max={SYNC_OFFSET_MAX_MS}
      step={10}
      value={draft ?? String(ch.syncOffsetMs)}
      aria-label={t('audio.adv.sync')}
      title={t('audio.adv.syncHint')}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={apply}
      onKeyDown={(e) => e.key === 'Enter' && apply()}
    />
  );
}

/**
 * Advanced audio properties of every mixer channel (Phase 5.4): mono,
 * balance, sync offset, monitoring and tracks. Each change goes to the host at
 * once; the table shows the values the host reports back (audio.changed).
 */
export function AudioAdvancedDialog({ focus, onClose }: { focus?: string; onClose: () => void }) {
  const { state, run } = useApp();
  const t = useT();
  const set = (ch: AudioChannel, params: Record<string, unknown>) => void run('audio.setAdvanced', { id: ch.id, ...params });
  const monitoringOk = state.audioInfo?.devices.monitoringAvailable ?? true;
  const monitorName =
    state.audioInfo?.devices.monitoring.find((d) => d.id === state.audioInfo?.monitoringDevice)?.name ?? state.audioInfo?.monitoringDevice ?? '';
  return (
    <Dialog
      title={t('audio.adv.title')}
      className="ui-dialog--wide"
      actions={
        <>
          <span className="grow small muted">{t('audio.adv.liveHint')}</span>
          <Button variant="primary" onClick={onClose}>
            {t('common.close')}
          </Button>
        </>
      }
    >
      <div className="adv-audio" data-testid="audio-advanced">
        <table className="adv-audio__table small">
          <thead>
            <tr>
              <th>{t('audio.adv.name')}</th>
              <th>{t('audio.adv.gain')}</th>
              <th>{t('audio.adv.mono')}</th>
              <th>{t('audio.adv.balance')}</th>
              <th>{t('audio.adv.sync')}</th>
              <th title={t('audio.adv.monitorHint')}>{t('audio.adv.monitor')}</th>
              <th colSpan={AUDIO_TRACKS.length}>{t('audio.adv.tracks')}</th>
            </tr>
            <tr>
              <th />
              <th className="muted">dB</th>
              <th />
              <th />
              <th className="muted">ms</th>
              <th />
              {AUDIO_TRACKS.map((n) => (
                <th key={n} className="muted">
                  {n}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {state.audio.map((ch) => {
              const tracks = trackSet(ch);
              return (
                <tr key={ch.id} className={ch.id === focus ? 'adv-audio__row--focus' : undefined}>
                  <td className="adv-audio__name" title={ch.device?.name || ch.name}>
                    {channelLabel(t, ch)} {ch.device?.status === 'not_found' && <Badge tone="danger">{t('audio.deviceMissing')}</Badge>}
                  </td>
                  <td>
                    <GainInput ch={ch} />
                  </td>
                  <td>
                    <input type="checkbox" checked={ch.mono} aria-label={t('audio.adv.mono')} onChange={(e) => set(ch, { mono: e.target.checked })} />
                  </td>
                  <td className="adv-audio__balance">
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={ch.balance}
                      aria-label={t('audio.adv.balance')}
                      onChange={(e) => set(ch, { balance: Number(e.target.value) })}
                      onDoubleClick={() => set(ch, { balance: 0.5 })}
                    />
                    <span className="mono">{balanceLabel(ch.balance)}</span>
                  </td>
                  <td>
                    <SyncInput ch={ch} />
                  </td>
                  <td>
                    <select
                      value={monitorMode(ch)}
                      disabled={!monitoringOk}
                      data-testid="adv-monitor"
                      aria-label={t('audio.adv.monitor')}
                      onChange={(e) => set(ch, monitorParams(e.target.value as MonitorMode, ch))}
                    >
                      {(['off', 'only', 'both'] as const).map((m) => (
                        <option key={m} value={m}>
                          {t(`audio.monitorMode.${m}`)}
                        </option>
                      ))}
                    </select>
                  </td>
                  {AUDIO_TRACKS.map((n) => (
                    <td key={n}>
                      <input
                        type="checkbox"
                        checked={tracks.has(n)}
                        aria-label={t('audio.adv.track', { n })}
                        onChange={(e) => set(ch, { tracks: toggleTrack(ch, n, e.target.checked) })}
                      />
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
        {state.audio.length === 0 && <p className="small muted">{t('audio.empty')}</p>}
        <p className="small muted">{t('audio.adv.monitorDevice', { name: monitorName })}</p>
        <p className="small warning">{t('audio.adv.feedbackHint')}</p>
        <p className="small muted">{t('audio.adv.tracksHint')}</p>
      </div>
    </Dialog>
  );
}
