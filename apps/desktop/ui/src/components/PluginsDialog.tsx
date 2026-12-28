import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT, type MessageKey } from '../i18n';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

interface Plugin {
  id: string;
  path: string;
  status: string;
  types: string;
  frontend: boolean;
  enabled: boolean;
}
interface List {
  plugins: Plugin[];
  restartNeeded: boolean;
}

/** Third-party OBS plugins (WP2): added only by choosing a file here; loaded at the next start. */
export function PluginsDialog({ onClose }: { onClose: () => void }) {
  const { bridge } = useApp();
  const t = useT();
  const lang = useLang();
  const [list, setList] = useState<List>({ plugins: [], restartNeeded: false });
  const [error, setError] = useState('');
  const [tools, setTools] = useState<{ name: string }[]>([]);

  const run = useCallback(
    async (cmd: 'plugin.add' | 'plugin.remove' | 'plugin.setEnabled', params: Record<string, unknown>) => {
      try {
        setError('');
        setList(await bridge.request<List>(cmd, params));
      } catch (e) {
        setError(describeError(lang, e));
      }
    },
    [bridge, lang],
  );
  useEffect(() => {
    let alive = true;
    bridge
      .request<List>('plugin.list')
      .then((r) => alive && setList(r))
      .catch(() => undefined);
    bridge
      .request<{ tools: { name: string }[] }>('frontend.tools')
      .then((r) => alive && setTools(r.tools))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [bridge]);

  const add = async () => {
    try {
      const r = await bridge.request<{ path: string }>('dialog.openFile', { mode: 'open', filter: 'OBS plugin (*.dll)|*.dll' }, 600000);
      if (r.path) await run('plugin.add', { path: r.path });
    } catch (e) {
      setError(describeError(lang, e));
    }
  };

  return (
    <Dialog
      title={t('plugins.title')}
      actions={
        <>
          <span className="grow small output__error" role="alert">
            {error}
          </span>
          <Button onClick={() => void add()} data-testid="plugins-add">
            {t('plugins.add')}
          </Button>
          <Button variant="primary" onClick={onClose}>
            {t('common.close')}
          </Button>
        </>
      }
    >
      <p className="small muted">{t('plugins.warning')}</p>
      {list.restartNeeded && <p className="small warning">{t('plugins.restart')}</p>}
      {list.plugins.length === 0 && <p className="small">{t('plugins.none')}</p>}
      <ul data-testid="plugins-list">
        {list.plugins.map((p) => (
          <li key={p.id}>
            <div className="mono small">{p.path}</div>
            <div className="small muted">
              {t(`plugins.status.${p.status}` as MessageKey)}
              {p.types ? ` · ${p.types}` : ''}
            </div>
            {p.frontend && <div className="small warning">{t('plugins.frontend')}</div>}
            <label className="small">
              <input type="checkbox" checked={p.enabled} onChange={(e) => void run('plugin.setEnabled', { id: p.id, enabled: e.target.checked })} data-testid="plugin-enabled" />
              {t('b5.plugins.enabled')}
            </label>{' '}
            <Button small onClick={() => void run('plugin.remove', { id: p.id })}>
              {t('plugins.remove')}
            </Button>
          </li>
        ))}
      </ul>
      {tools.length > 0 && (
        <div data-testid="plugin-tools">
          <p className="small muted">{t('b5.plugins.tools')}</p>
          {tools.map((tool, index) => (
            <Button key={index} small onClick={() => void bridge.request('frontend.runTool', { index }).catch((e) => setError(describeError(lang, e)))}>
              {tool.name}
            </Button>
          ))}
        </div>
      )}
    </Dialog>
  );
}
