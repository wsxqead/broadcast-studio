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

const TYPES = ['program', 'preview', 'multiview', 'source'] as const;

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
  const target = id || targets[0]?.id || '';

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
            onClick={() => call('projector.open', { type, ...(type === 'source' ? { id: target } : {}), ...(monitor >= 0 ? { monitor } : {}) })}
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
        {type === 'source' && (
          <label className="cfg-field">
            <span className="cfg-field__label small muted">{t('projector.target')}</span>
            <select value={target} onChange={(e) => setId(e.target.value)}>
              {targets.map((o) => (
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
        <p className="small muted">{t('projector.hint')}</p>
        {error && (
          <p className="small output__error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
