import { useCallback, useEffect, useRef, useState } from 'react';
import { broadcastSummary } from '../state/store';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useOcclusion } from '../app/occlusion';
import { useLang, useT } from '../i18n';
import type { FilterList, FilterType } from '../protocol/types';
import { channelLabel } from './AudioMixer';
import { PropertiesPanel } from './PropertiesPanel';
import { Button } from './ui/Button';

/** "Gain", "Gain 2", ... : a name the source does not use yet. */
export function nextFilterName(base: string, taken: string[]): string {
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n += 1) {
    const name = `${base} ${n}`;
    if (!taken.includes(name)) return name;
  }
}

/**
 * Filters of one source or mixer channel: audio (Phase 5.4) and video
 * (Phase 5.5, only for sources with video). Add from the host's
 * allow-list, enable/disable, reorder, remove, and edit the selected filter
 * with the generic properties form. Every change goes to the host, which
 * answers with the list read back from libobs. It floats like the properties
 * panel (the preview stays visible: occlusion, not a modal), so changes can
 * be heard while editing.
 */
export function FilterPanel({ sourceId, onClose }: { sourceId: string; onClose: () => void }) {
  const { bridge, state } = useApp();
  const t = useT();
  const lang = useLang();
  const ref = useRef<HTMLDivElement>(null);
  useOcclusion(ref, true);
  const [list, setList] = useState<FilterList | null>(null);
  const [types, setTypes] = useState<FilterType[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [addType, setAddType] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const channel = state.audio.find((c) => c.id === sourceId);
  // The preview shows this source alone while its filters are open (OBS's filter window preview).
  const hasVideo = !channel && types.some((x) => x.kind === 'video' && x.available);
  // Outside studio mode the preview is the only view of the program: it is not covered by default
  // while something is on air. In studio mode Program stays beside the source.
  const recording = state.recording?.state;
  const covering = !state.scenes?.studio?.enabled && (broadcastSummary(state).active > 0 || (!!recording && recording !== 'Idle' && recording !== 'Failed'));
  const [wanted, setPreview] = useState<boolean | null>(null);
  const preview = wanted ?? !covering;
  useEffect(() => {
    if (!hasVideo || !preview) return;
    // How much of the preview lies under this floating panel.
    const slot = document.querySelector('[data-testid=preview-slot]')?.getBoundingClientRect();
    const panel = ref.current?.getBoundingClientRect();
    const inset = slot && panel ? Math.max(0, Math.round(slot.right - panel.left)) : 0;
    void bridge.request('filter.preview', { sourceId, inset }).catch(() => undefined);
    return () => void bridge.request('filter.preview', { sourceId: '' }).catch(() => undefined);
  }, [bridge, sourceId, hasVideo, preview]);
  const title = channel ? channelLabel(t, channel) : (list?.sourceName ?? '…');

  useEffect(() => {
    bridge
      .request<FilterList>('filter.list', { sourceId })
      .then((r) => {
        setList(r);
        const avail = (r.types ?? []).filter((x) => x.available);
        setTypes(avail);
        setAddType((cur) => cur || (avail[0]?.id ?? ''));
        setSelected((cur) => cur ?? r.filters[0]?.name ?? null);
      })
      .catch((e: unknown) => setError(describeError(lang, e)));
    // Changes made elsewhere (another window of this UI, tests) arrive as events.
    return bridge.on('filter.changed', (d) => {
      if (d.sourceId === sourceId) setList(d);
    });
  }, [bridge, sourceId, lang]);

  const call = useCallback(
    (cmd: 'filter.add' | 'filter.remove' | 'filter.update', params: Record<string, unknown>) => {
      setBusy(true);
      return bridge
        .request<FilterList>(cmd, { sourceId, ...params })
        .then((r) => {
          setList(r);
          setError('');
          return r;
        })
        .catch((e: unknown) => {
          setError(describeError(lang, e));
          return null;
        })
        .finally(() => setBusy(false));
    },
    [bridge, sourceId, lang],
  );

  const filters = list?.filters ?? [];
  const add = () => {
    const ty = types.find((x) => x.id === addType);
    if (!ty) return;
    const name = nextFilterName(ty.name, filters.map((f) => f.name));
    void call('filter.add', { type: ty.id, name }).then((r) => r && setSelected(name));
  };
  const current = filters.find((f) => f.name === selected) ?? null;

  return (
    <div className="props-panel filter-panel" ref={ref} role="dialog" aria-label={t('filters.title', { name: title })} data-testid="filter-panel">
      <div className="props-panel__title">{t('filters.title', { name: title })}</div>
      <div className="props-panel__body">
        {hasVideo && (
          <label className="small">
            <input type="checkbox" data-testid="filter-preview" checked={preview} onChange={(e) => setPreview(e.target.checked)} /> {t(covering ? 'filters.previewOnAir' : 'filters.preview')}
          </label>
        )}
        <div className="filter-panel__add">
          <select className="ui-input grow" value={addType} aria-label={t('filters.type')} onChange={(e) => setAddType(e.target.value)} disabled={types.length === 0}>
            {(['video', 'audio'] as const).map((kind) => {
              const group = types.filter((ty) => (ty.kind ?? 'audio') === kind);
              return group.length === 0 ? null : (
                <optgroup key={kind} label={t(`filters.kind.${kind}`)}>
                  {group.map((ty) => (
                    <option key={ty.id} value={ty.id}>
                      {ty.name}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
          <Button small variant="primary" disabled={busy || !addType} onClick={add}>
            {t('filters.add')}
          </Button>
        </div>
        {filters.length === 0 ? (
          <p className="small muted">{t('filters.none')}</p>
        ) : (
          <ul className="list filter-list">
            {filters.map((f, i) => (
              <li key={f.name} className={`filter-list__item${f.name === selected ? ' list__item--selected' : ''}`}>
                <input
                  type="checkbox"
                  checked={f.enabled}
                  disabled={busy}
                  aria-label={t('filters.enabled', { name: f.name })}
                  onChange={(e) => void call('filter.update', { name: f.name, enabled: e.target.checked })}
                />
                <button type="button" className="filter-list__name grow" onClick={() => setSelected(f.name)} title={f.typeName}>
                  {f.name}{' '}
                  <span className="small muted">
                    {f.typeName}
                    {f.kind ? ` · ${t(`filters.kind.${f.kind}`)}` : ''}
                  </span>
                </button>
                <Button small disabled={busy || i === 0} aria-label={t('filters.up')} title={t('filters.up')} onClick={() => void call('filter.update', { name: f.name, index: i - 1 })}>
                  ↑
                </Button>
                <Button small disabled={busy || i === filters.length - 1} aria-label={t('filters.down')} title={t('filters.down')} onClick={() => void call('filter.update', { name: f.name, index: i + 1 })}>
                  ↓
                </Button>
                <Button
                  small
                  variant="danger"
                  disabled={busy}
                  aria-label={t('filters.remove', { name: f.name })}
                  title={t('filters.remove', { name: f.name })}
                  onClick={() => void call('filter.remove', { name: f.name }).then((r) => r && selected === f.name && setSelected(r.filters[0]?.name ?? null))}
                >
                  ✕
                </Button>
              </li>
            ))}
          </ul>
        )}
        <p className="small muted">{t('filters.orderHint')}</p>
        {current && (
          <fieldset className="prop__group">
            <legend className="small">{t('filters.settings', { name: current.name })}</legend>
            {current.supported ? (
              <PropertiesPanel key={`${sourceId}/${current.name}`} sourceId={sourceId} filter={current.name} embedded onClose={() => undefined} />
            ) : (
              <p className="small muted">{t('filters.unsupported')}</p>
            )}
          </fieldset>
        )}
      </div>
      {error && <p className="props-panel__error small output__error">{error}</p>}
      <div className="props-panel__actions">
        <span className="small muted grow">{t('props.liveHint')}</span>
        <Button variant="primary" onClick={onClose}>
          {t('common.close')}
        </Button>
      </div>
    </div>
  );
}
