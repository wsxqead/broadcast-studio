import { useCallback, useEffect, useState } from 'react';
import { findYoutubeChatDock, youtubeChatUrl } from '../app/chatDock';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT } from '../i18n';
import { Button } from './ui/Button';

interface Status {
  hasClient: boolean;
  connected: boolean;
  busy: boolean;
}

interface Broadcast {
  id: string;
  title: string;
  description: string;
  scheduledStartTime: string;
  status: string;
}

/**
 * YouTube account link (OUT-04). The user's own Google Cloud "desktop app" client signs in through the system
 * browser; ids, tokens and the stream key stay in the program and are never read back here.
 */
export function YouTubeAccount({ presetId, onServer }: { presetId: string; onServer: (server: string) => void }) {
  const { bridge, state } = useApp();
  const t = useT();
  const lang = useLang();
  const [status, setStatus] = useState<Status | null>(null);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [broadcasts, setBroadcasts] = useState<Broadcast[] | null>(null);
  const [current, setCurrent] = useState('');
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(() => bridge.request<Status>('account.get').then(setStatus).catch(() => undefined), [bridge]);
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
  // The chat page of the picked broadcast in a browser dock (the same dock for the next broadcast).
  const openChat = async (id: string) => {
    const dock = findYoutubeChatDock(state.docks?.docks ?? []);
    const url = youtubeChatUrl(id);
    if (dock) await bridge.request('dock.update', { id: dock.id, url, visible: true });
    else await bridge.request('dock.create', { name: t('account.youtube.chatName'), url, storage: 'shared', hiddenPolicy: 'keep', floating: false, side: 'right', muted: true });
    setMessage(t('account.youtube.chatAdded'));
  };
  if (!status) return null;
  const picked = broadcasts?.find((b) => b.id === current);

  return (
    <fieldset className="cfg" data-testid="youtube-account">
      <legend>{t('account.youtube.title')}</legend>
      {!status.hasClient ? (
        <>
          <p className="small muted">{t('account.youtube.clientHint')}</p>
          <div className="cfg-row">
            <input type="text" value={clientId} spellCheck={false} autoComplete="off" placeholder={t('account.youtube.clientId')} data-testid="yt-client-id" onChange={(e) => setClientId(e.target.value.trim())} />
            <input type="password" value={clientSecret} autoComplete="off" placeholder={t('account.youtube.clientSecret')} data-testid="yt-client-secret" onChange={(e) => setClientSecret(e.target.value.trim())} />
            <Button small disabled={busy || !clientId || !clientSecret} data-testid="yt-client-save" onClick={() => void run(() => bridge.request('account.setClient', { clientId, clientSecret }).then(() => setClientSecret('')))}>
              {t('account.youtube.save')}
            </Button>
          </div>
        </>
      ) : (
        <div className="cfg-row">
          <span className="small">{t(status.connected ? 'account.youtube.connected' : 'account.youtube.notConnected')}</span>
          {!status.connected && (
            <Button small disabled={busy} data-testid="yt-connect" onClick={() => void run(() => bridge.request('account.connect', {}, 200000))}>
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
              <Button small disabled={busy} data-testid="yt-apply" onClick={() => void run(async () => {
                const r = await bridge.request<{ server: string }>('account.apply', { presetId }, 60000);
                onServer(r.server);
                setMessage(t('account.youtube.applied'));
              })}>
                {t('account.youtube.apply')}
              </Button>
              <Button small disabled={busy} data-testid="yt-broadcasts" onClick={() => void run(() => bridge.request<{ broadcasts: Broadcast[] }>('account.broadcasts', {}, 60000).then((r) => {
                setBroadcasts(r.broadcasts);
                setCurrent(r.broadcasts[0]?.id ?? '');
                setTitle(r.broadcasts[0]?.title ?? '');
              }))}>
                {t('account.youtube.broadcasts')}
              </Button>
            </>
          )}
          <Button small disabled={busy} data-testid="yt-disconnect" onClick={() => void run(() => bridge.request(status.connected ? 'account.disconnect' : 'account.setClient', status.connected ? {} : { clientId: '', clientSecret: '' }, 60000).then(() => setBroadcasts(null)))}>
            {t(status.connected ? 'account.youtube.disconnect' : 'account.youtube.forget')}
          </Button>
        </div>
      )}
      {broadcasts && broadcasts.length === 0 && <p className="small muted">{t('account.youtube.none')}</p>}
      {broadcasts && picked && (
        <div className="cfg-row">
          <select value={current} data-testid="yt-broadcast" onChange={(e) => {
            setCurrent(e.target.value);
            setTitle(broadcasts.find((b) => b.id === e.target.value)?.title ?? '');
          }}>
            {broadcasts.map((b) => (
              <option key={b.id} value={b.id}>
                {b.title}
              </option>
            ))}
          </select>
          <input type="text" value={title} maxLength={100} aria-label={t('account.youtube.newTitle')} data-testid="yt-title" onChange={(e) => setTitle(e.target.value)} />
          <Button small disabled={busy || !title.trim()} data-testid="yt-title-save" onClick={() => void run(async () => {
            await bridge.request('account.setBroadcast', { broadcastId: picked.id, title: title.trim(), description: picked.description, scheduledStartTime: picked.scheduledStartTime }, 60000);
            setBroadcasts(broadcasts.map((b) => (b.id === picked.id ? { ...b, title: title.trim() } : b)));
            setMessage(t('account.youtube.saved'));
          })}>
            {t('account.youtube.saveTitle')}
          </Button>
          <Button small disabled={busy} data-testid="yt-chat-dock" onClick={() => void run(() => openChat(picked.id))}>
            {t('account.youtube.chatDock')}
          </Button>
        </div>
      )}
      {message && <p className="small muted" role="status">{message}</p>}
    </fieldset>
  );
}
