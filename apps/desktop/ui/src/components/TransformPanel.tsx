import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useApp } from '../app/context';
import { useOcclusion } from '../app/occlusion';
import { useT } from '../i18n';
import { TRANSFORM_ACTIONS, type ItemTransform } from '../protocol/types';
import { Button } from './ui/Button';

/**
 * Numeric placement editor of one scene item (Phase 5.3). Every change is a
 * host command (source.setTransform / source.transformAction, one undo step
 * each); the fields show the transform read back from libobs
 * (source.transformChanged), also when the item is dragged on the preview
 * while the panel is open. Floats without hiding the preview (occlusion).
 */
type Field = 'boundsWidth' | 'boundsHeight' | 'x' | 'y' | 'width' | 'height' | 'scaleX' | 'scaleY' | 'rot' | 'left' | 'top' | 'right' | 'bottom';

/** libobs alignment bits (left 1, right 2, top 4, bottom 8) in reading order. */
const ALIGNMENTS = [5, 4, 6, 1, 0, 2, 9, 8, 10] as const;

export function fmt(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/** Value shown for a field (scale in percent without the flip sign). */
export function fieldValue(tf: ItemTransform, f: Field): number {
  switch (f) {
    case 'scaleX':
      return Math.abs(tf.scaleX) * 100;
    case 'scaleY':
      return Math.abs(tf.scaleY) * 100;
    case 'left':
    case 'top':
    case 'right':
    case 'bottom':
      return tf.crop[f];
    default:
      return tf[f];
  }
}

/** Command parameters for a changed field (keep aspect: the other side follows). */
export function changeParams(tf: ItemTransform, f: Field, v: number, keepAspect: boolean): Record<string, unknown> {
  const ratio = tf.width > 0 ? tf.height / tf.width : 1;
  switch (f) {
    case 'width':
      return keepAspect ? { width: v, height: Math.max(1, v * ratio) } : { width: v };
    case 'height':
      return keepAspect && ratio > 0 ? { height: v, width: Math.max(1, v / ratio) } : { height: v };
    case 'scaleX':
    case 'scaleY': {
      const sx = Math.sign(tf.scaleX) || 1;
      const sy = Math.sign(tf.scaleY) || 1;
      if (keepAspect) return { scaleX: (sx * v) / 100, scaleY: (sy * v) / 100 };
      return f === 'scaleX' ? { scaleX: (sx * v) / 100 } : { scaleY: (sy * v) / 100 };
    }
    case 'left':
    case 'top':
    case 'right':
    case 'bottom':
      return { crop: { [f]: Math.round(v) } };
    default:
      return { [f]: v };
  }
}

export function TransformPanel({ sceneId, itemId, onClose }: { sceneId: string; itemId: number; onClose: () => void }) {
  const { bridge, run } = useApp();
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  useOcclusion(ref, true);
  const [tf, setTf] = useState<ItemTransform | null>(null);
  const [gone, setGone] = useState(false);
  const [draft, setDraft] = useState<Partial<Record<Field, string>>>({});
  const [keepAspect, setKeepAspect] = useState(true);

  useEffect(() => {
    let alive = true;
    bridge
      .request<ItemTransform>('source.getTransform', { sceneId, itemId })
      .then((r) => alive && setTf(r))
      .catch(() => alive && setGone(true));
    const offTf = bridge.on('source.transformChanged', (d) => {
      if (d.sceneId === sceneId && d.itemId === itemId) {
        setTf(d);
        setDraft({});
      }
    });
    // Lock / visibility changes and removal arrive with the scene item events.
    const offItem = bridge.on('source.changed', (d) => {
      if (d.sceneId === sceneId && d.itemId === itemId) setTf((cur) => (cur ? { ...cur, locked: d.locked, visible: d.visible, name: d.name } : cur));
    });
    const offScene = bridge.on('scene.changed', (d) => {
      if (d.sources.sceneId === sceneId && !d.sources.items.some((i) => i.itemId === itemId)) setGone(true);
    });
    return () => {
      alive = false;
      offTf();
      offItem();
      offScene();
    };
  }, [bridge, sceneId, itemId]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const locked = !!tf?.locked;
  const off = !tf || locked || gone;

  const commit = (f: Field) => {
    const raw = draft[f];
    if (!tf || raw === undefined) return;
    const v = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(v) || fmt(v) === fmt(fieldValue(tf, f))) {
      setDraft((d) => ({ ...d, [f]: undefined }));
      return;
    }
    void run('source.setTransform', { sceneId, itemId, ...changeParams(tf, f, v, keepAspect) }).then((ok) => {
      if (!ok) setDraft((d) => ({ ...d, [f]: undefined })); // show the engine value again
    });
  };

  const input = (f: Field, label: string, min?: number) => (
    <input
      className="ui-input prop__number"
      type="number"
      aria-label={label}
      min={min}
      disabled={off || (f !== 'x' && f !== 'y' && f !== 'rot' && !tf?.sourceWidth)}
      value={draft[f] ?? (tf ? fmt(fieldValue(tf, f)) : '')}
      onChange={(e) => setDraft((d) => ({ ...d, [f]: e.target.value }))}
      onBlur={() => commit(f)}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') commit(f);
      }}
      data-field={f}
    />
  );

  const pick = (key: 'alignment' | 'boundsType' | 'boundsAlignment', label: string, options: (string | number)[][], value: number) => (
    <select className="ui-input" aria-label={label} data-field={key} disabled={off} value={value} onChange={(e) => void run('source.setTransform', { sceneId, itemId, [key]: Number(e.target.value) })}>
      {options.map(([v, text]) => (
        <option key={v} value={v}>
          {text}
        </option>
      ))}
    </select>
  );

  return (
    <div className="props-panel transform-panel" ref={ref} role="dialog" aria-label={t('transform.title', { name: tf?.name ?? '' })} data-testid="transform-panel">
      <div className="props-panel__title">{t('transform.title', { name: tf?.name ?? '…' })}</div>
      <div className="props-panel__body">
        {gone ? (
          <p className="small muted">{t('transform.gone')}</p>
        ) : !tf ? (
          <p className="small muted">…</p>
        ) : (
          <>
            {locked && (
              <p className="prop__info small warning">
                {t('transform.locked')}{' '}
                <Button small onClick={() => void run('source.setLocked', { sceneId, itemId, locked: false })}>
                  {t('sources.unlock')}
                </Button>
              </p>
            )}
            <div className="prop">
              <span className="prop__label small">{t('transform.position')}</span>
              <span className="prop__row">
                {input('x', 'X')}
                {input('y', 'Y')}
              </span>
            </div>
            <div className="prop">
              <span className="prop__label small">{t('transform.size')}</span>
              <span className="prop__row">
                {input('width', t('transform.size'), 1)}
                {input('height', t('transform.size'), 1)}
                <label className="prop--inline small">
                  <input type="checkbox" checked={keepAspect} onChange={(e) => setKeepAspect(e.target.checked)} />
                  {t('transform.keepAspect')}
                </label>
              </span>
            </div>
            <div className="prop">
              <span className="prop__label small">{t('transform.scale')}</span>
              <span className="prop__row">
                {input('scaleX', t('transform.scale'), 0.01)}
                {input('scaleY', t('transform.scale'), 0.01)}
              </span>
            </div>
            <div className="prop">
              <span className="prop__label small">{t('transform.rotation')}</span>
              <span className="prop__row">{input('rot', t('transform.rotation'))}</span>
            </div>
            <div className="prop">
              <span className="prop__label small">{t('transform.crop')}</span>
              <span className="prop__row">
                {input('left', t('transform.cropLeft'), 0)}
                {input('top', t('transform.cropTop'), 0)}
                {input('right', t('transform.cropRight'), 0)}
                {input('bottom', t('transform.cropBottom'), 0)}
              </span>
              <span className="small muted">
                {t('transform.cropLeft')} · {t('transform.cropTop')} · {t('transform.cropRight')} · {t('transform.cropBottom')}
              </span>
            </div>
            <p className="prop__info small muted">
              {tf.sourceWidth ? t('transform.source', { w: tf.sourceWidth, h: tf.sourceHeight }) : t('transform.noSize')}
            </p>
            <div className="prop">
              <span className="prop__label small">{t('transform.alignment')}</span>
              <span className="prop__row">{pick('alignment', t('transform.alignment'), ALIGNMENTS.map((v) => [v, t(`transform.alignment.${v}`)]), tf.alignment)}</span>
            </div>
            <div className="prop">
              <span className="prop__label small">{t('transform.bounds')}</span>
              <span className="prop__row">{pick('boundsType', t('transform.bounds'), [0, 1, 2, 3, 4, 5, 6].map((v) => [v, t(`transform.bounds.${v as 0}`)]), tf.boundsType)}</span>
            </div>
            {tf.boundsType !== 0 && (
              <>
                <div className="prop">
                  <span className="prop__label small">{t('transform.boundsSize')}</span>
                  <span className="prop__row">
                    {input('boundsWidth', t('transform.boundsSize'), 1)}
                    {input('boundsHeight', t('transform.boundsSize'), 1)}
                  </span>
                </div>
                <div className="prop">
                  <span className="prop__label small">{t('transform.boundsAlignment')}</span>
                  <span className="prop__row">
                    {pick('boundsAlignment', t('transform.boundsAlignment'), ALIGNMENTS.map((v) => [v, t(`transform.alignment.${v}`)]), tf.boundsAlignment)}
                    <label className="prop--inline small">
                      <input type="checkbox" data-field="cropToBounds" disabled={off} checked={tf.cropToBounds} onChange={(e) => void run('source.setTransform', { sceneId, itemId, cropToBounds: e.target.checked })} />
                      {t('transform.cropToBounds')}
                    </label>
                  </span>
                </div>
              </>
            )}
            <div className="prop">
              <span className="prop__label small">{t('transform.align')}</span>
              <span className="transform-panel__actions">
                {TRANSFORM_ACTIONS.map((a) => (
                  <Button key={a} small disabled={off} onClick={() => void run('source.transformAction', { sceneId, itemId, action: a })}>
                    {t(`transform.action.${a}`)}
                  </Button>
                ))}
              </span>
            </div>
          </>
        )}
      </div>
      <div className="props-panel__actions">
        <span className="small muted grow">{t('transform.hint')}</span>
        <Button variant="primary" onClick={onClose}>
          {t('transform.close')}
        </Button>
      </div>
    </div>
  );
}
