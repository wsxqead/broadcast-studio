import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT } from '../i18n';
import { PropertiesPanel } from './PropertiesPanel';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

interface Script {
  id: string;
  path: string;
  loaded: boolean;
  description: string;
  log: string;
}

interface List {
  scripts: Script[];
  python: string;
  pythonLoaded: boolean;
  restartNeeded: boolean;
  pythonBundled?: boolean;
}

/** Lua and Python scripts (WP2): added only by choosing a file here; they run with this user's rights. */
export function ScriptsDialog({ onClose }: { onClose: () => void }) {
  const { bridge } = useApp();
  const t = useT();
  const lang = useLang();
  const [scripts, setScripts] = useState<Script[]>([]);
  const [open, setOpen] = useState('');
  const [python, setPython] = useState({ path: '', loaded: false, restart: false, bundled: false });
  const [folder, setFolder] = useState('');
  const [error, setError] = useState('');

  const show = useCallback((r: List) => {
    setScripts(r.scripts);
    setPython({ path: r.python, loaded: r.pythonLoaded, restart: r.restartNeeded, bundled: !!r.pythonBundled });
    setFolder(r.python);
  }, []);

  const run = useCallback(
    async (cmd: 'script.list' | 'script.add' | 'script.remove' | 'script.reload' | 'script.setPython', params?: Record<string, unknown>) => {
      try {
        setError('');
        show(await bridge.request<List>(cmd, params));
      } catch (e) {
        setError(describeError(lang, e));
      }
    },
    [bridge, lang, show],
  );
  useEffect(() => {
    let alive = true;
    bridge
      .request<List>('script.list')
      .then((r) => alive && show(r))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [bridge, show]);

  const add = async () => {
    try {
      const r = await bridge.request<{ path: string }>('dialog.openFile', { mode: 'open', filter: 'Lua, Python (*.lua;*.py)|*.lua;*.py' }, 600000);
      if (r.path) await run('script.add', { path: r.path });
    } catch (e) {
      setError(describeError(lang, e));
    }
  };

  return (
    <Dialog
      title={t('scripts.title')}
      actions={
        <>
          <span className="grow small output__error" role="alert">
            {error}
          </span>
          <Button onClick={() => void add()} data-testid="scripts-add">
            {t('scripts.add')}
          </Button>
          <Button variant="primary" onClick={onClose}>
            {t('common.close')}
          </Button>
        </>
      }
    >
      <p className="small muted">{t('scripts.warning')}</p>
      <div className="cfg-row small">
        <input
          className="grow"
          value={folder}
          placeholder={t('scripts.pythonPlaceholder')}
          onChange={(e) => setFolder(e.target.value)}
          aria-label={t('scripts.pythonFolder')}
        />
        <Button small disabled={folder === python.path} onClick={() => void run('script.setPython', { path: folder.trim() })}>
          {t('scripts.pythonApply')}
        </Button>
      </div>
      <p className="small muted">
        {t(python.restart ? 'scripts.pythonRestart' : python.loaded ? 'scripts.pythonLoaded' : python.bundled ? 'scripts.pythonBundled' : 'scripts.pythonNone')}
      </p>
      {scripts.length === 0 && <p className="small">{t('scripts.none')}</p>}
      <ul data-testid="scripts-list">
        {scripts.map((s) => (
          <li key={s.id}>
            <div className="mono small">{s.path}</div>
            <div className="small muted">{s.loaded ? s.description : t('scripts.notLoaded')}</div>
            <div className="cfg-row">
              <Button small disabled={!s.loaded} onClick={() => setOpen(open === s.id ? '' : s.id)}>
                {t('scripts.settings')}
              </Button>
              <Button small onClick={() => (setOpen(''), void run('script.reload', { id: s.id }))}>
                {t('scripts.reload')}
              </Button>
              <Button small onClick={() => (setOpen(''), void run('script.remove', { id: s.id }))}>
                {t('scripts.remove')}
              </Button>
            </div>
            {s.log && <pre className="small mono">{s.log}</pre>}
            {open === s.id && <PropertiesPanel sourceId="" script={s.id} embedded onClose={() => setOpen('')} />}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
