import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT } from '../i18n';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

interface Status {
  enabled: boolean;
  external: boolean;
  allowService: boolean;
  port: number;
  listening: boolean;
  error: '' | 'port_in_use' | 'no_password' | 'network';
  hasPassword: boolean;
  clients: number;
  /** Only in the answer that generated it. */
  password?: string;
}

/** External control over WebSocket (WP2): off by default, password required, this PC only unless chosen. */
export function RemoteControlDialog({ onClose }: { onClose: () => void }) {
  const { bridge } = useApp();
  const t = useT();
  const lang = useLang();
  const [status, setStatus] = useState<Status | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [external, setExternal] = useState(false);
  const [allowService, setAllowService] = useState(false);
  const [port, setPort] = useState('4456');
  const [password, setPassword] = useState('');
  const [generated, setGenerated] = useState('');
  const [error, setError] = useState('');

  const show = useCallback((s: Status) => {
    setStatus(s);
    setEnabled(s.enabled);
    setExternal(s.external);
    setAllowService(s.allowService);
    setPort(String(s.port));
  }, []);
  useEffect(() => {
    let alive = true;
    bridge
      .request<Status>('websocket.get')
      .then((s) => alive && show(s))
      .catch((e) => alive && setError(describeError(lang, e)));
    return () => {
      alive = false;
    };
  }, [bridge, lang, show]);

  const send = async (cmd: 'websocket.set' | 'websocket.setPassword', params: Record<string, unknown>) => {
    try {
      setError('');
      const s = await bridge.request<Status>(cmd, params);
      // A new password keeps the choices not saved yet.
      if (cmd === 'websocket.set') show(s);
      else {
        setStatus(s);
        setGenerated(s.password ?? '');
        setPassword('');
      }
    } catch (e) {
      setError(describeError(lang, e));
    }
  };

  return (
    <Dialog
      title={t('remote.title')}
      actions={
        <>
          <span className="grow small output__error" role="alert">
            {error}
          </span>
          <Button
            variant="primary"
            disabled={!status}
            onClick={() => void send('websocket.set', { enabled, external, allowService, port: Number(port) || 0 })}
            data-testid="remote-apply"
          >
            {t('remote.apply')}
          </Button>
          <Button onClick={onClose}>{t('common.close')}</Button>
        </>
      }
    >
      <p className="small muted">{t('remote.intro')}</p>
      <label className="cfg-row small">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} data-testid="remote-enabled" />
        {t('remote.enable')}
      </label>
      <label className="cfg-row small">
        {t('remote.port')}
        <input type="number" min={1024} max={65535} value={port} onChange={(e) => setPort(e.target.value)} data-testid="remote-port" />
      </label>
      <label className="cfg-row small">
        <input type="checkbox" checked={external} onChange={(e) => setExternal(e.target.checked)} />
        {t('remote.external')}
      </label>
      {external && <p className="small warning">{t('remote.externalWarning')}</p>}
      <label className="cfg-row small">
        <input type="checkbox" checked={allowService} onChange={(e) => setAllowService(e.target.checked)} data-testid="remote-service" />
        {t('b5.remote.service')}
      </label>
      {allowService && <p className="small warning">{t('b5.remote.serviceWarning')}</p>}
      <div className="cfg-row small">
        <input
          type="password"
          autoComplete="new-password"
          value={password}
          placeholder={status?.hasPassword ? t('remote.passwordSet') : t('remote.passwordNone')}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Button small disabled={password.length < 8} onClick={() => void send('websocket.setPassword', { password })}>
          {t('remote.setPassword')}
        </Button>
        <Button small onClick={() => void send('websocket.setPassword', {})} data-testid="remote-generate">
          {t('remote.generate')}
        </Button>
      </div>
      {generated && (
        <p className="small">
          {t('remote.generated')} <code className="mono" data-testid="remote-password">{generated}</code>
        </p>
      )}
      {status && (
        <p className="small" data-testid="remote-status">
          {status.listening
            ? t('remote.listening', { address: `ws://127.0.0.1:${status.port}`, n: status.clients })
            : status.error
              ? t(`remote.error.${status.error}`)
              : t('remote.off')}
        </p>
      )}
    </Dialog>
  );
}
