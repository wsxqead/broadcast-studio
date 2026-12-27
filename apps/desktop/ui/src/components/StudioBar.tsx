import { useRef, useState } from 'react';
import { useApp } from '../app/context';
import { useT } from '../i18n';
import { Button } from './ui/Button';
import { ButtonMenu, type MenuItem } from './ui/Menu';
import { Tooltip } from './ui/Tooltip';

/**
 * Studio mode controls (Phase 6.1, D-72), above the preview: mode switch,
 * the transition button (Preview -> Program), swap option and the warnings
 * about edits that reach the program. All state is the host's (`scenes.studio`).
 * In studio mode the native preview window shows Preview (left) and Program
 * (right); the labels row matches its two halves.
 */
function useStudio() {
  const { state, actions } = useApp();
  const t = useT();
  const studio = state.scenes?.studio;
  const enabled = !!studio?.enabled;
  const ready = state.engineReady && !!studio;
  const transitioning = !!state.scenes?.transitioning;
  const same = !!studio && studio.previewSceneId === studio.programSceneId;
  const names = (id?: string) => state.scenes?.scenes.find((s) => s.id === id)?.name ?? '';
  const sharedNames = studio?.shared.map((s) => s.name).join(', ') ?? '';
  return { state, actions, t, studio, enabled, ready, transitioning, same, names, sharedNames };
}


/**
 * T-bar: the transition from Program to Preview by hand. Only one request is on the way at a time (the latest
 * position is sent when it returns); letting go near an end finishes it or takes it back.
 */
function TBar({ disabled }: { disabled: boolean }) {
  const { bridge, state } = useApp();
  const t = useT();
  const held = state.scenes?.studio?.tbar ?? -1;
  const [drag, setDrag] = useState<number | null>(null);
  const flight = useRef(false);
  const next = useRef<{ value: number; release: boolean } | null>(null);
  const send = (value: number, release: boolean) => {
    // A release is not overtaken by a later move of the same gesture.
    next.current = { value, release: release || (next.current?.release ?? false) };
    if (flight.current) return;
    const step = () => {
      const p = next.current;
      next.current = null;
      if (!p) {
        flight.current = false;
        return;
      }
      void bridge
        .request('studio.tbar', p)
        .catch(() => undefined)
        .then(step);
    };
    flight.current = true;
    step();
  };
  const value = drag ?? Math.round(Math.max(0, held) * 1000);
  const release = () => {
    if (drag === null) return;
    send(drag / 1000, true);
    setDrag(null);
  };
  return (
    <input
      type="range"
      className="studio__tbar"
      data-testid="studio-tbar"
      aria-label={t('studio.tbar')}
      title={t('studio.tbarHint')}
      min={0}
      max={1000}
      value={value}
      disabled={disabled}
      onChange={(e) => {
        const v = Number(e.target.value);
        setDrag(v);
        send(v / 1000, false);
      }}
      onPointerUp={release}
      onKeyUp={release}
    />
  );
}

/** Studio mode switch, transition button and swap option: sit in the preview header (Phase 12: no extra row). */
export function StudioControls() {
  const { state, actions, t, studio, enabled, ready, transitioning, same: sameScene } = useStudio();
  // With duplication the scene on air can be sent again (to carry its edits over).
  const same = sameScene && !studio?.duplicate;
  const tr = state.transition;
  const quick = tr?.quick ?? [];
  const nameOf = (type: string) => [...(tr?.types ?? []), ...(tr?.instances ?? [])].find((x) => x.id === type)?.name ?? type;
  const quickLabel = (q: { type: string; durationMs: number }) =>
    q.durationMs === 300 && (q.type === 'cut_transition' || q.type === 'fade_transition') ? t(`studio.quick.${q.type}`) : `${nameOf(q.type)} ${q.durationMs}`;
  const moreItems: MenuItem[] = [
    {
      label: t('studio.quickAdd', { name: nameOf(tr?.type ?? ''), ms: tr?.durationMs ?? 0 }),
      disabled: !tr || quick.length >= 8 || quick.some((q) => q.type === tr.type && q.durationMs === tr.durationMs),
      onSelect: () => tr && void actions.transitionSetQuick([...quick, { type: tr.type, durationMs: tr.durationMs }]),
    },
    ...quick.map((q, i) => ({ label: t('studio.quickRemove', { name: `${nameOf(q.type)} ${q.durationMs} ms` }), onSelect: () => void actions.transitionSetQuick(quick.filter((_, j) => j !== i)) })),
    { label: t('studio.duplicate'), separator: true, checked: !!studio?.duplicate, onSelect: () => void actions.studioSetDuplicate(!studio?.duplicate) },
    {
      label: t('studio.duplicateSources'),
      checked: !!studio?.duplicateSources,
      disabled: !studio?.duplicate,
      onSelect: () => void actions.studioSetDuplicateSources(!studio?.duplicateSources),
    },
    { label: t('studio.vertical'), checked: !!studio?.vertical, onSelect: () => void actions.studioSetVertical(!studio?.vertical) },
  ];
  return (
    <span className="studio__row" data-testid="studio-bar">
      <Tooltip text={t('studio.toggleHint')}>
        <Button small aria-pressed={enabled} disabled={!ready} data-testid="studio-toggle" onClick={() => void actions.studioSetEnabled(!enabled)}>
          {t('studio.toggle')}
        </Button>
      </Tooltip>
      {enabled && (
        <>
          <Tooltip text={same ? t('reason.same_scene') : t('studio.transitionHint')}>
            <Button small variant="primary" disabled={!ready || transitioning || same} data-testid="studio-transition" onClick={() => void actions.studioTransition()}>
              {transitioning ? t('transition.running') : t('studio.transition')}
            </Button>
          </Tooltip>
          {quick.map((q) => (
            <Tooltip key={`${q.type}/${q.durationMs}`} text={t('studio.quickHint')}>
              <Button small disabled={!ready || transitioning || same} data-testid={`studio-quick-${q.type}`} onClick={() => void actions.studioQuickTransition(q.type, q.durationMs)}>
                {quickLabel(q)}
              </Button>
            </Tooltip>
          ))}
          <TBar disabled={!ready || (transitioning && (studio?.tbar ?? -1) < 0) || same} />
          <Tooltip text={t('studio.swapHint')}>
            <label className="small studio__swap">
              <input type="checkbox" checked={!!studio?.swap} disabled={!ready} onChange={(e) => void actions.studioSetSwap(e.target.checked)} />
              {t('studio.swap')}
            </label>
          </Tooltip>
          <ButtonMenu label={t('studio.more')} items={moreItems} testId="studio-more" />
        </>
      )}
    </span>
  );
}

/** Preview / Program names above the two halves of the native preview, and the warnings about shared edits. */
export function StudioStatus() {
  const { t, studio, enabled, names, sharedNames } = useStudio();
  if (!enabled || !studio) return null;
  return (
    <div className="studio" data-testid="studio-status">
      <div className="studio__labels small">
        <span className="studio__label studio__label--preview" data-testid="studio-preview-name">
          <span className="studio__tag studio__tag--preview">{t('studio.previewTag')}</span> <strong>{names(studio.previewSceneId)}</strong>
        </span>
        <span className="studio__label studio__label--program" data-testid="studio-program-name">
          <span className="studio__tag studio__tag--program">{t('studio.programTag')}</span> <strong>{names(studio.programSceneId)}</strong>
          {(studio.tbar ?? -1) >= 0 && (
            <span data-testid="studio-mix">
              {' '}
              → {names(studio.previewSceneId)} {Math.round((studio.tbar ?? 0) * 100)}%
            </span>
          )}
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
    </div>
  );
}
