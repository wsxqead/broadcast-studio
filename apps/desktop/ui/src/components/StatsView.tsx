import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { useT } from '../i18n';
import type { OutputInfo, ProcessStats } from '../protocol/types';

/** Missed / total with a percentage; "-" without frames. */
export function ratioText(missed: number, total: number): string {
  if (total <= 0) return '-';
  return `${missed} / ${total} (${((missed / total) * 100).toFixed(1)}%)`;
}

/** Warning from 1 %, error from 5 % (the thresholds OBS colours its statistics with). */
export function lagLevel(missed: number, total: number): '' | 'warn' | 'bad' {
  const p = total > 0 ? (missed / total) * 100 : 0;
  return p >= 5 ? 'bad' : p >= 1 ? 'warn' : '';
}

interface Base {
  lagged: number;
  total: number;
  skipped: number;
  encoded: number;
  outputs: Record<string, { dropped: number; frames: number }>;
}
const zero: Base = { lagged: 0, total: 0, skipped: 0, encoded: 0, outputs: {} };

/**
 * The statistics window: engine and output numbers from the event stream, plus
 * the process numbers asked once a second while this view exists.
 */
export function StatsView() {
  const { bridge, state } = useApp();
  const t = useT();
  const [proc, setProc] = useState<ProcessStats | null>(null);
  const [base, setBase] = useState<Base>(zero);
  const busy = useRef(false);
  useEffect(() => {
    const read = () => {
      if (busy.current) return;
      busy.current = true;
      void bridge
        .request<ProcessStats>('stats.get')
        .then(setProc)
        .catch(() => undefined)
        .finally(() => {
          busy.current = false;
        });
    };
    read();
    const timer = window.setInterval(read, 1000);
    return () => window.clearInterval(timer);
  }, [bridge]);

  const st = state.stats;
  const outputs: OutputInfo[] = [...state.outputOrder.map((id) => state.outputs[id]), ...(state.recording ? [state.recording] : [])];
  const lagged = (st?.laggedFrames ?? 0) - base.lagged;
  const total = (st?.totalFrames ?? 0) - base.total;
  const skipped = (st?.skippedFrames ?? 0) - base.skipped;
  const encoded = (proc?.encodedFrames ?? 0) - base.encoded;
  const recKbps = state.recording?.state === 'Streaming' ? state.recording.kbps : 0;
  const hoursLeft = proc && recKbps > 0 ? (proc.diskFreeMB * 8 * 1024) / recKbps / 3600 : 0;
  const reset = () =>
    setBase({
      lagged: st?.laggedFrames ?? 0,
      total: st?.totalFrames ?? 0,
      skipped: st?.skippedFrames ?? 0,
      encoded: proc?.encodedFrames ?? 0,
      outputs: Object.fromEntries(outputs.map((o) => [o.id, { dropped: o.droppedFrames, frames: o.frames }])),
    });
  const row = (key: string, label: string, value: string, level: '' | 'warn' | 'bad' = '') => (
    <tr data-testid={`stat-${key}`} data-level={level}>
      <th scope="row">{label}</th>
      <td className={`mono${level === 'bad' ? ' output__error' : level === 'warn' ? ' warning' : ''}`}>
        {value}
        {level && ` · ${t(level === 'bad' ? 'b4.stats.bad' : 'b4.stats.warn')}`}
      </td>
    </tr>
  );
  return (
    <main className="stats" data-testid="stats">
      <table className="stats__table">
        <tbody>
          {row('cpu', t('b4.stats.cpu'), proc?.cpuReady ? `${proc.cpuPercent.toFixed(1)}%` : '-')}
          {row('memory', t('b4.stats.memory'), proc ? `${proc.memoryMB.toFixed(0)} MB` : '-')}
          {row('disk', t('b4.stats.disk'), proc ? `${(proc.diskFreeMB / 1024).toFixed(1)} GB` : '-', proc && proc.diskFreeMB < 1024 ? 'bad' : '')}
          {row('diskTime', t('b4.stats.diskTime'), hoursLeft > 0 ? t('b4.stats.hours', { n: hoursLeft.toFixed(1) }) : '-')}
          {row('fps', t('b4.stats.fps'), st && proc ? `${st.activeFps.toFixed(2)} / ${proc.targetFps.toFixed(2)}` : '-')}
          {row('render', t('b4.stats.render'), st ? `${st.frameTimeMs.toFixed(2)} ms` : '-')}
          {row('lagged', t('b4.stats.lagged'), ratioText(lagged, total), lagLevel(lagged, total))}
          {row('skipped', t('b4.stats.skipped'), ratioText(skipped, encoded), lagLevel(skipped, encoded))}
        </tbody>
      </table>
      {outputs.map((o) => {
        const b = base.outputs[o.id];
        const dropped = o.droppedFrames - (b && o.droppedFrames >= b.dropped ? b.dropped : 0);
        const frames = o.frames - (b && o.frames >= b.frames ? b.frames : 0);
        const level = o.kind === 'record' ? '' : lagLevel(dropped, frames);
        return (
          <table className="stats__table" key={o.id} data-testid={`stat-output-${o.id}`}>
            <caption>
              {o.name} · {t(`b4.stats.state.${o.state}` as never)}
            </caption>
            <tbody>
              {row('bitrate', t('b4.stats.bitrate'), o.state === 'Streaming' ? `${o.kbps.toFixed(0)} kbps` : '-')}
              {row('data', t('b4.stats.data'), `${(o.bytesTotal / (1024 * 1024)).toFixed(1)} MB`)}
              {o.kind !== 'record' && row('dropped', t('b4.stats.dropped'), ratioText(dropped, frames), level)}
              {o.kind !== 'record' && row('congestion', t('b4.stats.congestion'), o.state === 'Streaming' ? `${(o.congestion * 100).toFixed(0)}%` : '-')}
            </tbody>
          </table>
        );
      })}
      <button type="button" className="ui-button ui-button--small" onClick={reset} data-testid="stats-reset">
        {t('b4.stats.reset')}
      </button>
    </main>
  );
}
