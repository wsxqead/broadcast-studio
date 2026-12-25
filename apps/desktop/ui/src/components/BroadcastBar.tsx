import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { formatBytes, formatDuration } from '../app/format';
import { useLang, useT, type MessageKey } from '../i18n';
import type { RecordingFiles } from '../protocol/types';
import { broadcastSummary } from '../state/store';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { Popover } from './ui/Popover';
import { usePending } from './usePending';

/**
 * Broadcast and recording controls, always visible in the top bar (Phase 12).
 * Everything shown is derived from engine state: counts and phases of the
 * outputs, the longest output uptime (the engine has no separate broadcast
 * clock) and the recording session. Ending a live broadcast asks first.
 */
export function BroadcastBar() {
  const { state, actions, bridge, dispatch, openConfig } = useApp();
  const t = useT();
  const lang = useLang();
  const [pendingAll, wrapAll] = usePending();
  const [pendingRec, wrapRec] = usePending();
  // Open popovers keep the element they hang from (null = closed).
  const [confirm, setConfirm] = useState<HTMLElement | null>(null);
  const [info, setInfo] = useState<HTMLElement | null>(null);
  const b = broadcastSummary(state);
  const disabled = !state.engineReady || !!state.shutdown;
  const rec = state.recording;
  const recActive = !!rec && rec.state !== 'Idle' && rec.state !== 'Failed';
  const recStopping = rec?.state === 'Stopping';
  // WP2: pause / split of the recording, and the replay buffer.
  const replay = state.replay;
  const replayOn = !!replay && replay.state !== 'Idle' && replay.state !== 'Failed';
  const [pendingReplay, wrapReplay] = usePending();
  const send = (cmd: 'recording.pause' | 'recording.resume' | 'recording.split' | 'recording.addChapter' | 'replay.start' | 'replay.stop' | 'replay.save') =>
    bridge
      .request(cmd)
      .then(() => undefined)
      .catch((e: unknown) => dispatch({ type: 'notice', level: 'error', text: describeError(lang, e), at: Date.now() }));
  useEffect(() => {
    const note = (level: 'info' | 'error', text: string) => dispatch({ type: 'notice', level, text, at: Date.now() });
    const offSaved = bridge.on('replay.saved', (d) => note('info', t('replay.savedNotice', { name: d.name })));
    const offRemux = bridge.on('recording.remuxed', (d) =>
      note(d.ok ? 'info' : 'error', d.ok ? t('rec.remux.done', { name: d.output }) : t('rec.remux.failed', { name: d.name })),
    );
    return () => {
      offSaved();
      offRemux();
    };
  }, [bridge, dispatch, t]);
  const recPreset = (state.config?.items.profile.find((p) => p.id === state.config?.activeProfileId) as { recordingPresetId?: string } | undefined)?.recordingPresetId;

  // Phase 16: when a recording ends, say which file it made and how big it is (read back from disk).
  const wasActive = useRef(false);
  const lastPath = useRef('');
  useEffect(() => {
    if (rec?.path) lastPath.current = rec.path;
    if (recActive) {
      wasActive.current = true;
      return;
    }
    if (!wasActive.current || rec?.state === 'Stopping') return;
    wasActive.current = false;
    if (rec?.state === 'Failed') return; // the error is already shown
    const name = lastPath.current.split(/[\\/]/).pop() ?? '';
    if (!name) return;
    void bridge
      .request<RecordingFiles>('recording.list')
      .then((r) => r.items.find((f) => f.name === name))
      .catch(() => undefined)
      .then((f) =>
        dispatch({
          type: 'notice',
          level: 'info',
          text: f ? t('rec.files.done', { name, size: formatBytes(f.size) }) : t('rec.files.doneNoSize', { name }),
          at: Date.now(),
        }),
      );
  }, [recActive, rec?.state, rec?.path, bridge, dispatch, t]);

  // Phase 5.4: the host checks folder, free space and format first; refusals are translated.
  const startRecording = () =>
    bridge
      .request<{ path: string; lowDisk?: boolean; freeBytes?: number }>('recording.start')
      .then((r) => {
        if (r.lowDisk) dispatch({ type: 'notice', level: 'info', text: t('rec.lowDisk', { free: formatBytes(r.freeBytes ?? 0) }), at: Date.now() });
      })
      .catch((e: unknown) => dispatch({ type: 'notice', level: 'error', text: describeError(lang, e), at: Date.now() }));

  const onStopClick = (el: HTMLElement) => {
    // Only a broadcast that is really on air asks first; cancelling a connection attempt does not.
    if (b.streaming + b.reconnecting > 0) setConfirm(el);
    else wrapAll(() => actions.outputStopAll());
  };

  // What is going on besides "on air": one short chip per non-zero phase.
  const phases: { key: MessageKey; n: number; tone: 'info' | 'warn' | 'danger' }[] = [
    { key: 'live.connecting', n: b.connecting, tone: 'info' },
    { key: 'live.reconnecting', n: b.reconnecting, tone: 'warn' },
    { key: 'live.stopping', n: b.stopping, tone: 'warn' },
    { key: 'live.failed', n: b.failed, tone: 'danger' },
  ];
  const onAir = b.streaming + b.reconnecting;

  return (
    <div className="bcast" role="group" aria-label={t('controls.title')}>
      <section className="bcast__sec" data-testid="bcast-section-live">
        <div className="bcast__row">
          <span className="bcast__status" data-testid="bcast-status">
            {onAir > 0 ? <Badge tone="live">{t('live.onAir', { live: onAir, total: b.total })}</Badge> : <span className="small muted">{t('live.idle')}</span>}
            {phases.map((p) => p.n > 0 && (
              <Badge key={p.key} tone={p.tone}>
                {t(p.key, { n: p.n })}
              </Badge>
            ))}
          </span>
          <span className="mono bcast__time" title={t('live.elapsed')} data-testid="bcast-elapsed">
            {onAir > 0 ? formatDuration(b.elapsedS) : '--:--:--'}
          </span>
        </div>
        {b.active > 0 ? (
          <Button variant="danger" icon="stop" className="bcast__btn" disabled={disabled || pendingAll} onClick={(e) => onStopClick(e.currentTarget)} data-testid="bcast-stop">
            {t('live.stop')}
          </Button>
        ) : (
          <Button
            variant="primary"
            icon="play"
            className="bcast__btn"
            title={b.total === 0 ? t('live.noOutputs') : undefined}
            disabled={disabled || pendingAll || b.total === 0 || b.stopping > 0}
            onClick={() => wrapAll(() => actions.outputStartAll())}
            data-testid="bcast-start"
          >
            {b.stopping > 0 ? t('live.stopWorking') : t('live.start')}
          </Button>
        )}
      </section>
      {confirm && onAir > 0 && (
        <Popover anchor={confirm} label={t('live.confirmTitle')} onClose={() => setConfirm(null)}>
          <div className="bcast__confirm" data-testid="bcast-confirm">
            <strong>{t('live.confirmTitle')}</strong>
            <p className="small">{t('live.confirmBody', { n: onAir })}</p>
            <div className="bcast__confirm-actions">
              <Button autoFocus onClick={() => setConfirm(null)}>
                {t('live.confirmKeep')}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setConfirm(null);
                  wrapAll(() => actions.outputStopAll());
                }}
                data-testid="bcast-confirm-stop"
              >
                {t('live.confirmStop')}
              </Button>
            </div>
          </div>
        </Popover>
      )}
      <section className="bcast__sec" data-testid="bcast-section-rec">
        <div className="bcast__row">
          <span className="bcast__status">
            {rec && rec.state !== 'Idle' && rec.state !== 'Streaming' ? (
              <Badge tone={rec.state === 'Failed' ? 'danger' : 'info'}>
                {rec.state === 'Stopping' ? t('rec.stopping') : rec.state === 'Failed' ? t('state.Failed') : t('rec.starting')}
              </Badge>
            ) : (
              <span className="small muted">{rec?.paused ? t('rec.paused') : recActive ? t('rec.recording') : t('rec.waiting')}</span>
            )}
            {(rec?.path || rec?.format || rec?.lastError) && (
              <IconButton icon="info" label={t('rec.info')} small active={!!info} onClick={(e) => setInfo(info ? null : e.currentTarget)} data-testid="rec-info-button" />
            )}
          </span>
          <span className="mono bcast__time" title={t('rec.elapsed')} data-testid="rec-elapsed">
            {rec?.state === 'Streaming' ? formatDuration(rec.uptimeS) : '--:--:--'}
          </span>
        </div>
        {recActive ? (
          <Button variant="danger" icon="stop" className="bcast__btn" disabled={disabled || pendingRec || recStopping} onClick={() => wrapRec(() => actions.recordingStop())} data-testid="rec-stop">
            {t('rec.stop')}
          </Button>
        ) : (
          <Button icon="record" className="bcast__btn" disabled={disabled || pendingRec} onClick={() => wrapRec(startRecording)} data-testid="rec-start">
            {t('rec.button')}
          </Button>
        )}
        {rec?.state === 'Streaming' && (
          <div className="bcast__row" data-testid="rec-controls">
            <Button
              small
              disabled={disabled || (!rec.paused && !rec.canPause)}
              title={!rec.paused && !rec.canPause ? t(rec.pauseDivided ? 'reason.rec_pause_divided' : 'reason.rec_pause_shared') : undefined}
              onClick={() => void send(rec.paused ? 'recording.resume' : 'recording.pause')}
              data-testid="rec-pause"
            >
              {rec.paused ? t('rec.resume') : t('rec.pause')}
            </Button>
            {(rec.format === 'mp4' || rec.format === 'mov') && (
              <Button small disabled={disabled || rec.paused} title={t('rec.chapterHint')} onClick={() => void send('recording.addChapter')} data-testid="rec-chapter">
                {t('rec.chapter')}
              </Button>
            )}
            {rec.split && (
              <Button small disabled={disabled || rec.paused} onClick={() => void send('recording.split')} data-testid="rec-split">
                {t('rec.splitNow')}
              </Button>
            )}
          </div>
        )}
      </section>
      <section className="bcast__sec" data-testid="bcast-section-replay">
        <div className="bcast__row">
          <Button
            small
            disabled={disabled || pendingReplay || !replay || replay.state === 'Stopping'}
            onClick={() => wrapReplay(() => send(replayOn ? 'replay.stop' : 'replay.start'))}
            data-testid="replay-toggle"
          >
            {replayOn ? t('replay.stop') : t('replay.start')}
          </Button>
          {replayOn && (
            <Button small disabled={disabled || replay?.state !== 'Streaming'} onClick={() => void send('replay.save')} data-testid="replay-save">
              {t('replay.save')}
            </Button>
          )}
        </div>
      </section>
      {info && rec && (
        <Popover anchor={info} label={t('rec.info')} onClose={() => setInfo(null)}>
          <div className="bcast__info small" data-testid="rec-info">
            {rec.path && (
              <div className="bcast__path" title={rec.path}>
                {t('rec.file')}: {rec.path}
              </div>
            )}
            {rec.state === 'Streaming' && <div className="mono">{formatBytes(rec.bytesTotal)}</div>}
            {rec.format && (
              <div className="muted">
                {t(`rec.format.${rec.format}` as MessageKey)} · {rec.encoderName} · {rec.profile} · {t('rec.trackCount', { n: rec.audioTracks ?? 1 })}
                {rec.state === 'Streaming' && ` · ${rec.videoShared ? t('outputs.shared') : t('outputs.own')}`}
              </div>
            )}
            {rec.lastError && <div className="output__error">{rec.lastError}</div>}
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setInfo(null);
                openConfig('recordingPreset', recPreset);
              }}
            >
              {t('rec.settings')}
            </button>
          </div>
        </Popover>
      )}
    </div>
  );
}
