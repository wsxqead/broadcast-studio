import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT } from '../i18n';
import { Button } from './ui/Button';

interface Status {
  hasClient: boolean;
  connected: boolean;
  busy: boolean;
  redirectUri: string;
}

/**
 * CHZZK and SOOP account link. Both services need the application's secret, so the user registers an application
 * of their own; ids, secrets, tokens and the stream key stay in the program and are never read back here.
 */
export function LinkedAccount({ platform, presetId, onServer }: { platform: 'chzzk' | 'soop'; presetId: string; onServer: (server: string) => void }) {
  const { bridge } = useApp();
  const t = useT();
  const lang = useLang();
  const [status, setStatus] = useState<Status | null>(null);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [partner, setPartner] = useState('');
  const [title, setTitle] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(() => bridge.request<Status>('account.linkGet', { platform }).then(setStatus).catch(() => undefined), [bridge, platform]);
  useEffect(() => void refresh(), [refresh]);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setMessage('');
    try {
      await work();
    } catch (e) {
      setMessage(describeError(lang, e));
    } finally {
      setBusy(false);
      void refresh();
    }
  };
  if (!status) return null;
  const name = platform === 'chzzk' ? 'CHZZK' : 'SOOP';
  const call = <T,>(cmd: 'account.linkSetClient' | 'account.linkDisconnect' | 'account.linkApply' | 'account.linkTitle' | 'account.linkSetTitle', params: object = {}) =>
    bridge.request<T>(cmd, { platform, ...params }, 60000);

  return (
    <fieldset className="cfg" data-testid={`${platform}-account`}>
      <legend>{t('account.link.title', { d: name })}</legend>
      {!status.hasClient ? (
        <>
          <p className="small muted">{t(`account.link.hint.${platform}`)}</p>
          <p className="small">
            {t('account.link.redirect')}: <code data-testid="link-redirect" style={{ userSelect: 'all', wordBreak: 'break-all' }}>{status.redirectUri}</code>
          </p>
          <div className="cfg-row">
            <input type="text" value={clientId} spellCheck={false} autoComplete="off" placeholder={t('account.youtube.clientId')} data-testid="link-client-id" onChange={(e) => setClientId(e.target.value.trim())} />
            <input type="password" value={clientSecret} autoComplete="off" placeholder={t('account.youtube.clientSecret')} data-testid="link-client-secret" onChange={(e) => setClientSecret(e.target.value.trim())} />
            {platform === 'soop' && (
              <input type="text" value={partner} spellCheck={false} autoComplete="off" placeholder={t('account.link.partner')} aria-label={t('account.link.partner')} onChange={(e) => setPartner(e.target.value)} />
            )}
            <Button small disabled={busy || !clientId || !clientSecret} data-testid="link-client-save" onClick={() => void run(() => call('account.linkSetClient', { clientId, clientSecret, partner: partner.trim() }).then(() => setClientSecret('')))}>
              {t('account.youtube.save')}
            </Button>
          </div>
        </>
      ) : (
        <div className="cfg-row">
          <span className="small">{t(status.connected ? 'account.youtube.connected' : 'account.youtube.notConnected')}</span>
          {!status.connected && (
            <Button small disabled={busy} data-testid="link-connect" onClick={() => void run(() => bridge.request('account.linkConnect', { platform }, 200000))}>
              {t('account.youtube.connect')}
            </Button>
          )}
          {busy && !status.connected && (
            <Button small onClick={() => void bridge.request('account.cancel').catch(() => undefined)}>
              {t('close.cancel')}
            </Button>
          )}
          {status.connected && (
            <>
              <Button small disabled={busy} data-testid="link-apply" onClick={() => void run(async () => {
                const r = await call<{ server: string }>('account.linkApply', { presetId });
                if (r.server) onServer(r.server);
                setMessage(t(r.server ? 'account.youtube.applied' : 'account.link.serverKept'));
              })}>
                {t('account.youtube.apply')}
              </Button>
              <Button small disabled={busy} data-testid="link-title-load" onClick={() => void run(() => call<{ title: string }>('account.linkTitle').then((r) => setTitle(r.title)))}>
                {t('account.link.load')}
              </Button>
            </>
          )}
          <Button small disabled={busy} data-testid="link-disconnect" onClick={() => void run(() => call(status.connected ? 'account.linkDisconnect' : 'account.linkSetClient', status.connected ? {} : { clientId: '', clientSecret: '', partner: '' }).then(() => setTitle(null)))}>
            {t(status.connected ? 'account.youtube.disconnect' : 'account.youtube.forget')}
          </Button>
        </div>
      )}
      {status.connected && title !== null && (
        <div className="cfg-row">
          <input type="text" value={title} maxLength={platform === 'soop' ? 75 : 100} aria-label={t('account.link.current')} data-testid="link-title" onChange={(e) => setTitle(e.target.value)} />
          <Button small disabled={busy || !title.trim()} data-testid="link-title-save" onClick={() => void run(async () => {
            await call('account.linkSetTitle', { title: title.trim() });
            setMessage(t('account.youtube.saved'));
          })}>
            {t('account.youtube.saveTitle')}
          </Button>
        </div>
      )}
      {status.connected && <p className="small muted" data-testid="link-chat-hint">{t('account.link.chat')}</p>}
      {message && <p className="small muted" role="status">{message}</p>}
    </fieldset>
  );
}
