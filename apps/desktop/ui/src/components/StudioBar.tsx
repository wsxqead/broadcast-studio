import { useApp } from '../app/context';
import { useT } from '../i18n';
import { Button } from './ui/Button';
import { Tooltip } from './ui/Tooltip';

/**
 * Studio mode controls (Phase 6.1, D-72), above the preview: mode switch,
 * the transition button (Preview -> Program), swap option and the warnings
 * about edits that reach the program. All state is the host's (`scenes.studio`).
 * In studio mode the native preview window shows Preview (left) and Program
 * (right); the labels row matches its two halves.
 */
export function StudioBar() {
  const { state, run } = useApp();
  const t = useT();
  const studio = state.scenes?.studio;
  const enabled = !!studio?.enabled;
  const ready = state.engineReady && !!studio;
  const transitioning = !!state.scenes?.transitioning;
  const same = !!studio && studio.previewSceneId === studio.programSceneId;
  const names = (id?: string) => state.scenes?.scenes.find((s) => s.id === id)?.name ?? '';
  const sharedNames = studio?.shared.map((s) => s.name).join(', ') ?? '';

  return (
    <div className="studio" data-testid="studio-bar">
      <div className="studio__row">
        <Tooltip text={t('studio.toggleHint')}>
          <Button small aria-pressed={enabled} disabled={!ready} data-testid="studio-toggle" onClick={() => void run('studio.set', { enabled: !enabled })}>
            {t('studio.toggle')}
          </Button>
        </Tooltip>
        {enabled && (
          <>
            <Tooltip text={same ? t('reason.same_scene') : t('studio.transitionHint')}>
              <Button
                small
                variant="primary"
                disabled={!ready || transitioning || same}
                data-testid="studio-transition"
                onClick={() => void run('studio.transition')}
              >
                {transitioning ? t('transition.running') : t('studio.transition')}
              </Button>
            </Tooltip>
            <Tooltip text={t('studio.swapHint')}>
              <label className="small studio__swap">
                <input type="checkbox" checked={!!studio?.swap} disabled={!ready} onChange={(e) => void run('studio.set', { swap: e.target.checked })} />
                {t('studio.swap')}
              </label>
            </Tooltip>
          </>
        )}
      </div>
      {enabled && studio && (
        <>
          <div className="studio__labels small">
            <span className="studio__label studio__label--preview" data-testid="studio-preview-name">
              {t('studio.preview')}: <strong>{names(studio.previewSceneId)}</strong>
            </span>
            <span className="studio__label studio__label--program" data-testid="studio-program-name">
              {t('studio.program')}: <strong>{names(studio.programSceneId)}</strong>
            </span>
          </div>
          {studio.live && (
            <div className="studio__warn small" role="status" data-testid="studio-live">
              {t('studio.live')}
            </div>
          )}
          {!studio.live && studio.sharedCount > 0 && (
            <div className="studio__warn small" role="status" data-testid="studio-shared">
              {t('studio.shared', { n: studio.sharedCount, names: sharedNames + (studio.sharedCount > studio.shared.length ? '…' : '') })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
