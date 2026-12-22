import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT } from '../i18n';
import type { InstanceInfo } from '../protocol/types';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

const POLL_MS = 1500;

/**
 * Named instances (WP2): several copies of the program, each with its own
 * profiles, scenes, settings, stream keys, logs and recordings. This dialog
 * creates them and starts them; it never deletes anything.
 */
export function InstanceDialog({ onClose }: { onClose: () => void }) {
  const { bridge } = useApp();
  const t = useT();
  const lang = useLang();
  const [list, setList] = useState<InstanceInfo[]>([]);
  const [name, setName] = useState('');
  const [copy, setCopy] = useState(false);
  const [error, setError] = useState('');

  const request = useCallback(
    (cmd: 'instance.list' | 'instance.create' | 'instance.launch', params?: Record<string, unknown>) =>
      bridge
        .request<{ instances: InstanceInfo[] }>(cmd, params)
        .then((r) => {
          setList(r.instances);
          return true;
        })
        .catch((e: unknown) => {
          setError(describeError(lang, e));
          return false;
        }),
    [bridge, lang],
  );

  useEffect(() => {
    void request('instance.list');
    const timer = window.setInterval(() => void request('instance.list'), POLL_MS);
    return () => window.clearInterval(timer);
  }, [request]);

  const create = () => {
    setError('');
    void request('instance.create', { name: name.trim(), copy }).then((ok) => ok && setName(''));
  };

  return (
    <Dialog title={t('instance.title')} actions={<Button onClick={onClose}>{t('common.close')}</Button>}>
      <div className="cfg" data-testid="instance-dialog">
        <p className="small muted">{t('instance.intro')}</p>
        <table className="cfg-table small">
          <tbody>
            {list.map((i) => (
              <tr key={i.name} data-testid="instance-row">
                <td>{i.name || t('instance.default')}</td>
                <td>
                  {i.current ? <Badge tone="ok">{t('instance.current')}</Badge> : i.running ? <Badge tone="warn">{t('instance.running')}</Badge> : null}
                </td>
                <td>
                  <Button small disabled={i.running} onClick={() => (setError(''), void request('instance.launch', { name: i.name }))}>
                    {t('instance.launch')}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="cfg-actions">
          <input
            className="ui-input grow"
            data-testid="instance-name"
            aria-label={t('instance.name')}
            placeholder={t('instance.name')}
            maxLength={32}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && name.trim() && create()}
          />
          <Button small data-testid="instance-create" disabled={!name.trim()} onClick={create}>
            {t('instance.create')}
          </Button>
        </div>
        <label className="prop--inline small">
          <input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} />
          {t('instance.copy')}
        </label>
        <p className="small muted">{t('instance.notes')}</p>
        {error && <p className="small output__error">{error}</p>}
      </div>
    </Dialog>
  );
}
