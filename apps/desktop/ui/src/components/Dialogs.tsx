import { useApp } from '../app/context';
import { PRODUCT_VERSION } from '../app/product';
import { BrandMark } from '../brand/BrandMark';
import { BRAND_NAME_EN, BRAND_NAME_KO } from '../brand/brand';
import { useT } from '../i18n';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const { state } = useApp();
  const t = useT();
  const v = state.video;
  return (
    <Dialog title={t('settings.title')} actions={<Button onClick={onClose}>{t('settings.close')}</Button>}>
      <p className="muted small">{t('settings.readonly')}</p>
      <h4>{t('settings.video')}</h4>
      <p className="mono small">{v ? `${v.baseWidth}×${v.baseHeight} @ ${v.fps} fps · ${state.capabilities?.videoEncoder ?? ''}` : '-'}</p>
      <h4>{t('settings.outputs')}</h4>
      <ul className="small mono">
        {state.outputOrder.map((id) => {
          const o = state.outputs[id];
          return (
            <li key={id}>
              {o.name}: rtmp://{o.server}/live · {o.profile} · key: ••••••
            </li>
          );
        })}
      </ul>
      <h4>{t('settings.recording')}</h4>
      <p className="mono small">{state.recording?.path || '-'}</p>
      <h4>{t('settings.runtime')}</h4>
      <p className="mono small">
        protocol v{state.info?.protocol} · {state.info?.mode} · browser source {state.capabilities?.browserSource ? 'on' : 'off'} · QApplication{' '}
        {state.capabilities?.qtApplication ? 'on' : 'off'}
      </p>
    </Dialog>
  );
}

export function AboutDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  return (
    <Dialog title={t('about.title')} actions={<Button onClick={onClose}>{t('common.close')}</Button>}>
      <div className="about__head">
        <BrandMark size={40} />
        <div>
          <strong className="about__name">{BRAND_NAME_EN}</strong> <span className="muted">· {BRAND_NAME_KO}</span>
          <div className="small muted mono">v{PRODUCT_VERSION}</div>
        </div>
      </div>
      <p className="muted">{t('about.body')}</p>
    </Dialog>
  );
}

export function CloseDialog() {
  const { state, dispatch, run } = useApp();
  const t = useT();
  const req = state.closeRequest;
  if (!req) return null;
  return (
    <Dialog
      title={t('close.title')}
      actions={
        <>
          <Button onClick={() => dispatch({ type: 'dismissClose' })}>{t('close.cancel')}</Button>
          <Button variant="danger" onClick={() => void run('app.quit', { confirmed: true })}>
            {t('close.confirm')}
          </Button>
        </>
      }
    >
      <p>{t('close.body')}</p>
      {req.outputs.length > 0 && (
        <p className="small">
          {t('close.outputs')}: {req.outputs.map((o) => state.outputs[o.id]?.name ?? o.id).join(', ')}
        </p>
      )}
      {req.recording && <p className="small">{t('close.recording')}</p>}
    </Dialog>
  );
}

export function ShutdownOverlay() {
  const { state } = useApp();
  const t = useT();
  const s = state.shutdown;
  if (!s) return null;
  return (
    <Dialog title={t('shutdown.title')} actions={<span className="small muted mono">{t('shutdown.elapsed', { s: s.elapsedS.toFixed(1) })}</span>}>
      <p>{s.phase === 'stopping' ? t('shutdown.stopping') : t('shutdown.releasing')}</p>
      <ul className="small mono">
        {s.pending.map((p) => (
          <li key={p.id}>
            {state.outputs[p.id]?.name ?? p.id}: {t(`state.${p.state}`)} ({p.stateElapsedS.toFixed(1)}s)
          </li>
        ))}
      </ul>
      <p className="small muted">{t('outputs.stoppingHint')}</p>
    </Dialog>
  );
}
