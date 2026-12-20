import { useApp } from '../app/context';
import { useT } from '../i18n';
import { activeOutputCount } from '../state/store';
import { Icon } from './ui/Icon';

export function StatusBar() {
  const { state } = useApp();
  const t = useT();
  const st = state.stats;
  const engine = state.engineError ? t('engine.error') : state.engineReady ? t('engine.ready') : t('engine.starting');
  const notice = state.notices[state.notices.length - 1];
  const rec = state.recording?.state === 'Streaming';
  return (
    <footer className="statusbar small">
      <span className={`statusbar__dot${state.engineReady ? ' statusbar__dot--ok' : state.engineError ? ' statusbar__dot--err' : ''}`} />
      <span>{engine}</span>
      <span className="mono">
        {t('status.fps')} {st ? st.activeFps.toFixed(1) : '-'}
      </span>
      <span className="mono">
        {t('status.frameTime')} {st ? `${st.frameTimeMs.toFixed(2)} ms` : '-'}
      </span>
      <span className="mono">
        {t('status.lagged')} {st ? st.laggedFrames : '-'}
      </span>
      <span className="statusbar__shrink">
        {t('status.encoder')}: {state.capabilities?.videoEncoder ?? '-'}
      </span>
      <span>{t('status.activeOutputs', { n: activeOutputCount(state) })}</span>
      <span>
        {t('status.recording')}: {rec ? t('rec.recording') : t('rec.idle')}
      </span>
      <span className="grow" />
      {notice && (
        <span className={`statusbar__notice statusbar__notice--${notice.level}`}>
          <Icon name={notice.level === 'error' ? 'error' : 'info'} size={14} /> {notice.text}
        </span>
      )}
    </footer>
  );
}
