import { useApp } from '../app/context';
import { formatBytes, formatDuration } from '../app/format';
import { useT } from '../i18n';
import { stateTone } from './stateTone';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Panel } from './ui/Panel';
import { usePending } from './usePending';

export function ControlBar({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { state, run } = useApp();
  const t = useT();
  const [pendingAll, wrapAll] = usePending();
  const [pendingRec, wrapRec] = usePending();
  const rec = state.recording;
  const recording = rec && rec.state !== 'Idle' && rec.state !== 'Failed';
  const disabled = !state.engineReady || !!state.shutdown;
  return (
    <Panel title={t('controls.title')} className="area-controls" actions={<Button small onClick={onOpenSettings}>{t('menu.settings')}</Button>}>
      <div className="controls">
        <div className="controls__label small muted">{t('controls.broadcast')}</div>
        <div className="controls__row">
          <Button variant="primary" disabled={disabled || pendingAll} onClick={() => wrapAll(() => run('output.startAll'))}>
            {t('outputs.startAll')}
          </Button>
          <Button disabled={disabled || pendingAll} onClick={() => wrapAll(() => run('output.stopAll'))}>
            {t('outputs.stopAll')}
          </Button>
        </div>
        <div className="controls__label small muted">{t('controls.recording')}</div>
        <div className="controls__row">
          {recording ? (
            <Button variant="danger" disabled={disabled || pendingRec || rec?.state === 'Stopping'} onClick={() => wrapRec(() => run('recording.stop'))}>
              {t('rec.stop')}
            </Button>
          ) : (
            <Button variant="primary" disabled={disabled || pendingRec} onClick={() => wrapRec(() => run('recording.start'))}>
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
        {rec?.lastError && <div className="small output__error">{rec.lastError}</div>}
      </div>
    </Panel>
  );
}
