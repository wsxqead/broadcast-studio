import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT } from '../i18n';
import type { Command, SourceSummary } from '../protocol/types';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

interface ProjectorState {
  monitors: { width: number; height: number; primary: boolean }[];
  open: number;
}

const TYPES = ['program', 'preview', 'multiview', 'source', 'interact'] as const;
const SIDES = ['top', 'bottom', 'left', 'right', 'scenesOnly'] as const;
// Cells offered: beside Preview and Program, or filling the window.
const WITH_PICTURES = [8, 16, 18, 24];
const SCENES_ONLY = [4, 9, 16, 25];
const cellsOf = (side: string) => (side === 'scenesOnly' ? SCENES_ONLY : WITH_PICTURES);

interface MultiviewLayout {
  layout: (typeof SIDES)[number];
  scenes: number;
  names: boolean;
  safeAreas: boolean;
}

/** The multiview's last layout, kept in this window's storage. */
function savedLayout(): MultiviewLayout {
  const d: MultiviewLayout = { layout: 'top', scenes: 8, names: true, safeAreas: false };
  try {
    const v = JSON.parse(window.localStorage.getItem('ui.multiview') ?? '{}') as Partial<MultiviewLayout>;
    const layout = SIDES.find((s) => s === v.layout) ?? d.layout;
    return {
      layout,
      scenes: cellsOf(layout).find((n) => n === v.scenes) ?? cellsOf(layout)[0],
      names: v.names ?? d.names,
      safeAreas: v.safeAreas ?? d.safeAreas,
    };
  } catch {
    return d;
  }
}

/** Opens a projector window (or full screen on a monitor) and closes them all. */
export function ProjectorDialog({ onClose }: { onClose: () => void }) {
  const { bridge, state } = useApp();
  const t = useT();
  const lang = useLang();
  const [info, setInfo] = useState<ProjectorState | null>(null);
  const [sources, setSources] = useState<SourceSummary[]>([]);
  const [type, setType] = useState<(typeof TYPES)[number]>('program');
  const [id, setId] = useState('');
  const [monitor, setMonitor] = useState(-1);
  const [error, setError] = useState('');
  const [multi, setMulti] = useState<MultiviewLayout>(savedLayout);
  const change = (patch: Partial<MultiviewLayout>) => {
    const next = { ...multi, ...patch };
    setMulti(next);
    window.localStorage.setItem('ui.multiview', JSON.stringify(next));
  };

  const call = (cmd: Command, params: Record<string, unknown> = {}) => {
    setError('');
    void bridge
      .request<ProjectorState>(cmd, params)
      .then(setInfo)
      .catch((e: unknown) => setError(describeError(lang, e)));
  };
  useEffect(() => {
    void bridge.request<ProjectorState>('projector.list').then(setInfo).catch(() => undefined);
    void bridge
      .request<{ sources: SourceSummary[] }>('source.listAll')
      .then((r) => setSources(r.sources.filter((s) => !s.isScene)))
      .catch(() => undefined);
  }, [bridge]);

  const targets = [...(state.scenes?.scenes ?? []).map((s) => ({ id: s.id, name: s.name })), ...sources.map((s) => ({ id: s.id, name: s.name }))];
  const pages = sources.filter((s) => s.type === 'browser_source').map((s) => ({ id: s.id, name: s.name }));
  const choices = type === 'interact' ? pages : targets;
  const target = choices.find((c) => c.id === id)?.id ?? choices[0]?.id ?? '';

  return (
    <Dialog
      title={t('menu.projector')}
      actions={
        <>
          <Button disabled={!info?.open} data-testid="projector-close-all" onClick={() => call('projector.close')}>
            {t('projector.closeAll', { n: info?.open ?? 0 })}
          </Button>
          <Button
            variant="primary"
            data-testid="projector-open"
            disabled={(type === 'interact' || type === 'source') && !target}
            onClick={() => call('projector.open', { type, ...(type === 'source' || type === 'interact' ? { id: target } : {}), ...(type === 'multiview' ? multi : {}), ...(monitor >= 0 ? { monitor } : {}) })}
          >
            {t('projector.open')}
          </Button>
          <Button onClick={onClose}>{t('common.close')}</Button>
        </>
      }
    >
      <div className="cfg" data-testid="projector-dialog">
        <label className="cfg-field">
          <span className="cfg-field__label small muted">{t('projector.type')}</span>
          <select data-testid="projector-type" value={type} onChange={(e) => setType(e.target.value as (typeof TYPES)[number])}>
            {TYPES.map((v) => (
              <option key={v} value={v}>
                {t(`projector.${v}`)}
              </option>
            ))}
          </select>
        </label>
        {type === 'multiview' && (
          <>
            <label className="cfg-field">
              <span className="cfg-field__label small muted">{t('projector.layout')}</span>
              <select data-testid="multiview-layout" value={multi.layout} onChange={(e) => {
                  const layout = e.target.value as MultiviewLayout['layout'];
                  change({ layout, scenes: cellsOf(layout).includes(multi.scenes) ? multi.scenes : cellsOf(layout)[0] });
                }}>
                {SIDES.map((v) => (
                  <option key={v} value={v}>
                    {t(`projector.side.${v}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="cfg-field">
              <span className="cfg-field__label small muted">{t('projector.cells')}</span>
              <select data-testid="multiview-cells" value={multi.scenes} onChange={(e) => change({ scenes: Number(e.target.value) })}>
                {cellsOf(multi.layout).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label className="prop--inline small">
              <input type="checkbox" checked={multi.names} onChange={(e) => change({ names: e.target.checked })} /> {t('projector.names')}
            </label>
            <label className="prop--inline small">
              <input type="checkbox" checked={multi.safeAreas} onChange={(e) => change({ safeAreas: e.target.checked })} /> {t('projector.safeAreas')}
            </label>
          </>
        )}
        {(type === 'source' || type === 'interact') && (
          <label className="cfg-field">
            <span className="cfg-field__label small muted">{t('projector.target')}</span>
            <select value={target} onChange={(e) => setId(e.target.value)}>
              {choices.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="cfg-field">
          <span className="cfg-field__label small muted">{t('projector.where')}</span>
          <select data-testid="projector-monitor" value={monitor} onChange={(e) => setMonitor(Number(e.target.value))}>
            <option value={-1}>{t('projector.window')}</option>
            {info?.monitors.map((m, i) => (
              <option key={i} value={i}>
                {t('projector.monitor', { n: i + 1, w: m.width, h: m.height })}
                {m.primary ? t('projector.primary') : ''}
              </option>
            ))}
          </select>
        </label>
        <p className="small muted">{t(type === 'interact' ? 'projector.interactHint' : 'projector.hint')}</p>
        {error && (
          <p className="small output__error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
