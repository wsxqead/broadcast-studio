import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { GUIDE_STEPS, cardPosition, targetBox } from '../app/guide';
import { newOcclusionId, setOcclusion } from '../app/occlusion';
import { useT } from '../i18n';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';

const RING_GAP = 3; // px between the target and the ring (the ring is outside the target)

/**
 * First-run feature guide (Phase 14): a flat highlight ring around one part of
 * the real main screen and a card that explains it. Rules from Phase 10 (the
 * preview is a native window above the HTML): no full-window dimming, no
 * transform, animation, blur, translucency or shadow; the ring lies outside the
 * target (never over the video) and the card registers its rectangle as an
 * occlusion so the host cuts it out of the preview where they overlap.
 * Keys: Right/Enter next, Left previous, Esc skip.
 */
export function FeatureGuide({ onClose }: { onClose: (reason: 'done' | 'skip') => void }) {
  const t = useT();
  const [i, setI] = useState(0);
  const [tick, setTick] = useState(0); // bumped when the window or a panel changes size
  const card = useRef<HTMLDivElement>(null);
  const occId = useRef(newOcclusionId());
  const step = GUIDE_STEPS[i];
  const last = i === GUIDE_STEPS.length - 1;

  // Read from the real DOM at render time; `tick` re-renders it after a resize.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- tick is the invalidation signal
  const box = useMemo(() => targetBox(step.targets), [step, tick]);

  const layout = useCallback(() => {
    const b = box;
    const el = card.current;
    if (el) {
      // Position first, then register the final rectangle (the host cuts it out of the native preview).
      const r = el.getBoundingClientRect();
      const p = cardPosition(b, { width: r.width, height: r.height }, { width: window.innerWidth, height: window.innerHeight });
      el.style.left = `${p.left}px`;
      el.style.top = `${p.top}px`;
      setOcclusion(occId.current, { x: p.left, y: p.top, width: r.width, height: r.height });
    }
  }, [box]);

  useLayoutEffect(() => {
    layout();
  }, [layout]);
  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    const ro = new ResizeObserver(bump);
    ro.observe(document.body);
    window.addEventListener('resize', bump);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', bump);
    };
  }, []);
  useEffect(() => {
    const id = occId.current;
    return () => setOcclusion(id, null);
  }, []);

  const next = useCallback(() => (last ? onClose('done') : setI((n) => n + 1)), [last, onClose]);
  const prev = useCallback(() => setI((n) => Math.max(0, n - 1)), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose('skip');
      else if (e.key === 'ArrowRight' || e.key === 'Enter') next();
      else if (e.key === 'ArrowLeft') prev();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [next, prev, onClose]);
  useEffect(() => {
    card.current?.querySelector<HTMLElement>('[data-guide-primary]')?.focus();
  }, [i]);

  return (
    <>
      {box && (
        <div
          className="guide-ring"
          data-testid="guide-ring"
          style={{ left: box.x - RING_GAP - 3, top: box.y - RING_GAP - 3, width: box.width + 2 * (RING_GAP + 3), height: box.height + 2 * (RING_GAP + 3) }}
          aria-hidden="true"
        />
      )}
      <div ref={card} className="guide-card" role="dialog" aria-label={t('guide.title')} data-testid="guide-card" data-step={step.id}>
        <div className="guide-card__head">
          <span className="guide-card__count small muted mono" data-testid="guide-count">
            {i + 1} / {GUIDE_STEPS.length}
          </span>
          <span className="grow" />
          <IconButton icon="close" label={t('guide.close')} small onClick={() => onClose('skip')} data-testid="guide-close" />
        </div>
        <strong className="guide-card__title">{t(step.title)}</strong>
        <p className="guide-card__body">{t(step.body)}</p>
        {!box && step.missing && <p className="guide-card__body small muted">{t(step.missing)}</p>}
        {last && <p className="small muted">{t('guide.reopen')}</p>}
        <div className="guide-card__dots" aria-hidden="true">
          {GUIDE_STEPS.map((s, n) => (
            <span key={s.id} className={n === i ? 'is-on' : ''} />
          ))}
        </div>
        <div className="guide-card__actions">
          <Button small onClick={() => onClose('skip')} data-testid="guide-skip">
            {t('guide.skip')}
          </Button>
          <span className="grow" />
          <Button small disabled={i === 0} onClick={prev} data-testid="guide-prev">
            {t('guide.prev')}
          </Button>
          <Button small variant="primary" onClick={next} data-guide-primary data-testid="guide-next">
            {last ? t('guide.done') : t('guide.next')}
          </Button>
        </div>
      </div>
    </>
  );
}
