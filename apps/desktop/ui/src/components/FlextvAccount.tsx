import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT } from '../i18n';
import { Button } from './ui/Button';

interface Status {
  available: boolean;
  connected: boolean;
  busy: boolean;
}

interface Profile {
  nickname: string;
  channelId?: number;
}

/**
 * FLEXTV account link. Sign-in happens in the system browser; tokens and the stream key stay in the program and
 * are never read back here. Typing the server and key by hand keeps working without a link.
 */
export function FlextvAccount({ presetId, onServer }: { presetId: string; onServer: (server: string) => void }) {
  const { bridge } = useApp();
  const t = useT();
  const lang = useLang();
  const [status, setStatus] = useState<Status | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(() => bridge.request<Status>('account.flextvGet').then(setStatus).catch(() => undefined), [bridge]);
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
  const loadProfile = useCallback(() => bridge.request<Profile>('account.flextvProfile', {}, 60000).then(setProfile), [bridge]);
  const connected = status?.connected === true;
  useEffect(() => {
    if (!connected) return;
    loadProfile().catch((e) => {
      setMessage(describeError(lang, e));
      void refresh();
    });
  }, [connected, loadProfile, lang, refresh]);

  if (!status?.available) return null;

  return (
    <fieldset className="cfg" data-testid="flextv-account">
      <legend>{t('account.flextv.title')}</legend>
      <div className="cfg-row">
        <span className="small" data-testid="flextv-state">
          {!connected
            ? t('account.flextv.notConnected')
            : profile
              ? [profile.nickname, profile.channelId ? t('account.flextv.channel', { d: String(profile.channelId) }) : t('account.flextv.noChannel')].filter(Boolean).join(' · ')
              : t('account.flextv.connected')}
        </span>
        {!connected && (
          <Button small disabled={busy} data-testid="flextv-connect" onClick={() => void run(() => bridge.request('account.flextvConnect', {}, 200000))}>
            {t('account.flextv.connect')}
          </Button>
        )}
        {busy && !connected && (
          <Button small onClick={() => void bridge.request('account.cancel').catch(() => undefined)}>
            {t('close.cancel')}
          </Button>
        )}
        {connected && (
          <>
            <Button small disabled={busy} data-testid="flextv-apply" onClick={() => void run(async () => {
              const r = await bridge.request<{ server: string }>('account.flextvApply', { presetId }, 60000);
              onServer(r.server);
              setMessage(t('account.youtube.applied'));
            })}>
              {t('account.youtube.apply')}
            </Button>
            <Button small disabled={busy} data-testid="flextv-disconnect" onClick={() => void run(() => bridge.request('account.flextvDisconnect', {}, 60000).then(() => setProfile(null)))}>
              {t('account.youtube.disconnect')}
            </Button>
          </>
        )}
      </div>
      {message && <p className="small muted" role="status">{message}</p>}
    </fieldset>
  );
}
