import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { formatBytes, formatDuration } from '../app/format';
import { useLang, useT, type MessageKey } from '../i18n';
import { stateTone } from './stateTone';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Panel } from './ui/Panel';
import { usePending } from './usePending';

export function ControlBar({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { state, actions, bridge, dispatch, openConfig } = useApp();
  const lang = useLang();
  const t = useT();
  const [pendingAll, wrapAll] = usePending();
  const [pendingRec, wrapRec] = usePending();
  const rec = state.recording;
  const recording = rec && rec.state !== 'Idle' && rec.state !== 'Failed';
  const disabled = !state.engineReady || !!state.shutdown;
  // Phase 5.4: the host checks folder, free space and format first; refusals are translated.
  const startRecording = () =>
    bridge
      .request<{ path: string; lowDisk?: boolean; freeBytes?: number }>('recording.start')
      .then((r) => {
        if (r.lowDisk) dispatch({ type: 'notice', level: 'info', text: t('rec.lowDisk', { free: formatBytes(r.freeBytes ?? 0) }), at: Date.now() });
      })
      .catch((e: unknown) => dispatch({ type: 'notice', level: 'error', text: describeError(lang, e), at: Date.now() }));
  const recPresetId = (state.config?.items.profile.find((p) => p.id === state.config?.activeProfileId) as { recordingPresetId?: string } | undefined)
    ?.recordingPresetId;
  return (
    <Panel title={t('controls.title')} className="area-controls" actions={<Button small variant="ghost" icon="settings" onClick={onOpenSettings}>{t('menu.settings')}</Button>}>
      <div className="controls">
        <div className="controls__label small muted">{t('controls.broadcast')}</div>
        <div className="controls__row">
          <Button variant="primary" icon="play" disabled={disabled || pendingAll} onClick={() => wrapAll(() => actions.outputStartAll())}>
            {t('outputs.startAll')}
          </Button>
          <Button icon="stop" disabled={disabled || pendingAll} onClick={() => wrapAll(() => actions.outputStopAll())}>
            {t('outputs.stopAll')}
          </Button>
        </div>
        <div className="controls__label small muted">{t('controls.recording')}</div>
        <div className="controls__row">
          {recording ? (
            <Button variant="danger" icon="stop" disabled={disabled || pendingRec || rec?.state === 'Stopping'} onClick={() => wrapRec(() => actions.recordingStop())}>
              {t('rec.stop')}
            </Button>
          ) : (
            <Button variant="primary" icon="record" disabled={disabled || pendingRec} onClick={() => wrapRec(startRecording)}>
              {t('rec.start')}
            </Button>
          )}
          {rec && <Badge tone={stateTone(rec.state)}>{rec.state === 'Streaming' ? t('rec.recording') : t(`state.${rec.state}`)}</Badge>}
          {rec && rec.state === 'Streaming' && (
            <span className="mono small">
              {formatDuration(rec.uptimeS)} · {formatBytes(rec.bytesTotal)}
            </span>
          )}
        </div>
        {rec?.path && (
          <div className="small muted controls__path" title={rec.path}>
            {t('rec.file')}: {rec.path}
          </div>
        )}
        {rec?.format && (
          <div className="small muted" data-testid="rec-info">
            {t(`rec.format.${rec.format}` as MessageKey)} · {rec.encoderName} · {rec.profile} · {t('rec.trackCount', { n: rec.audioTracks ?? 1 })}
            {rec.state === 'Streaming' && ` · ${rec.videoShared ? t('outputs.shared') : t('outputs.own')}`}{' '}
            <button type="button" className="link-button" onClick={() => openConfig('recordingPreset', recPresetId)}>
              {t('rec.settings')}
            </button>
          </div>
        )}
        {rec?.lastError && <div className="small output__error">{rec.lastError}</div>}
      </div>
    </Panel>
  );
}
