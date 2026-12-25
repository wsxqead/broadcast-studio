import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT, type MessageKey } from '../i18n';
import type { CrashInfo, UpdateState } from '../protocol/types';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

const URL_KEY = 'bs.updateUrl';
const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`;

/**
 * Update check / download / install (Phase 7, docs/35). Nothing is contacted until the user presses "check".
 * The host verifies the signed update information and the downloaded file; this dialog only shows the result.
 * Installing needs the user's explicit click and is refused by the host while streaming or recording.
 */
export function UpdateDialog({ onClose }: { onClose: () => void }) {
  const { bridge } = useApp();
  const t = useT();
  const lang = useLang();
  const [st, setSt] = useState<UpdateState | null>(null);
  const [url, setUrl] = useState(() => localStorage.getItem(URL_KEY) ?? '');
  const [error, setError] = useState('');

  useEffect(() => {
    const off = bridge.on('update.state', setSt);
    bridge.request<UpdateState>('update.getState').then(setSt).catch((e: unknown) => setError(describeError(lang, e)));
    return off;
  }, [bridge, lang]);

  const call = (cmd: 'update.check' | 'update.download' | 'update.cancel' | 'update.apply', params: Record<string, unknown> = {}) => {
    setError('');
    bridge.request<UpdateState>(cmd, params).then(setSt).catch((e: unknown) => {
      const m = e instanceof Error ? e.message : '';
      const key = `update.refused.${m.replace('update request refused: ', '')}` as MessageKey;
      const text = t(key);
      setError(text === key ? describeError(lang, e) : text);
    });
  };
  const state = st?.state ?? 'idle';
  const busy = state === 'checking' || state === 'downloading' || state === 'verifying' || state === 'applying';
  const errKey = `update.err.${st?.errorCode ?? ''}` as MessageKey;
  const errText = state === 'error' ? (t(errKey) === errKey ? t('update.err.generic', { d: `${st?.errorCode ?? ''}` }) : t(errKey)) : '';
  const blockedKey = `update.blocked.${st?.blockedReason ?? ''}` as MessageKey;

  return (
    <Dialog
      title={t('update.title')}
      className="update-dialog"
      actions={
        <>
          {state === 'ready' && (
            <Button
              variant="primary"
              disabled={!!st?.blockedReason}
              title={st?.blockedReason ? t(blockedKey) : undefined}
              onClick={() => call('update.apply')}
              data-testid="update-apply"
            >
              {t('update.install')}
            </Button>
          )}
          {state === 'available' && (
            <Button variant="primary" onClick={() => call('update.download')} data-testid="update-download">
              {t('update.download', { s: mb(st?.size ?? 0) })}
            </Button>
          )}
          {(state === 'downloading' || state === 'checking') && <Button onClick={() => call('update.cancel')}>{t('update.cancel')}</Button>}
          {!busy && state !== 'ready' && state !== 'available' && (
            <Button
              variant="primary"
              disabled={!url.trim() && !st?.serverConfigured}
              onClick={() => {
                localStorage.setItem(URL_KEY, url.trim());
                call('update.check', url.trim() ? { url: url.trim() } : {});
              }}
              data-testid="update-check"
            >
              {t('update.check')}
            </Button>
          )}
          <Button onClick={onClose} disabled={state === 'applying'}>
            {t('update.close')}
          </Button>
        </>
      }
    >
      <p className="small muted">{t('update.intro')}</p>
      <p className="small">
        {t('update.current')}: <b data-testid="update-current">{st?.currentVersion ?? ''}</b>
        {st?.latestVersion && state !== 'upToDate' && (
          <>
            {' '}
            · {t('update.latest')}: <b data-testid="update-latest">{st.latestVersion}</b>
          </>
        )}
      </p>
      <label className="small">
        {t('update.url')}
        <input
          type="text"
          value={url}
          placeholder="https://…/update-manifest.json"
          disabled={busy || state === 'ready'}
          onChange={(e) => setUrl(e.target.value)}
          data-testid="update-url"
          spellCheck={false}
        />
      </label>
      {!url.trim() && !st?.serverConfigured && <p className="small muted">{t('update.noServer')}</p>}
      <p className="small" data-testid="update-state" data-state={state}>
        {t(`update.state.${state}` as MessageKey)}
        {(state === 'downloading' || state === 'verifying') && st && st.size > 0 && ` ${mb(st.downloaded)} / ${mb(st.size)}`}
      </p>
      {state === 'downloading' && <progress max={st?.size ?? 1} value={st?.downloaded ?? 0} style={{ width: '100%' }} />}
      {(state === 'available' || state === 'ready') && st && st.notes.length > 0 && (
        <ul className="small" data-testid="update-notes">
          {st.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}
      {state === 'ready' && st?.blockedReason && (
        <p className="small warning" data-testid="update-blocked" data-reason={st.blockedReason}>
          {t(blockedKey)}
        </p>
      )}
      {state === 'ready' && !st?.blockedReason && <p className="small muted">{t('update.installHint')}</p>}
      {errText && (
        <p className="small warning" role="alert" data-testid="update-error" data-code={st?.errorCode}>
          {errText}
        </p>
      )}
      {error && (
        <p className="small warning" role="alert" data-testid="update-refused">
          {error}
        </p>
      )}
    </Dialog>
  );
}

/** Shown once after a run that ended unexpectedly or left crash dumps. Nothing is sent anywhere. */
export function CrashNoticeDialog({ info, onClose }: { info: CrashInfo; onClose: () => void }) {
  const { bridge } = useApp();
  const t = useT();
  return (
    <Dialog
      title={t('crash.title')}
      actions={
        <>
          {info.dumps > 0 && (
            <Button onClick={() => void bridge.request('diag.openCrashFolder')} data-testid="crash-open">
              {t('crash.open')}
            </Button>
          )}
          <Button
            onClick={() => {
              void bridge.request('settings.set', { safeModeNext: true }).then(() => bridge.request('diag.ackCrash')).finally(onClose);
            }}
            data-testid="crash-safe-mode"
          >
            {t('env.safeModeNext')}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              void bridge.request('diag.ackCrash').finally(onClose);
            }}
            data-testid="crash-dismiss"
          >
            {t('crash.dismiss')}
          </Button>
        </>
      }
    >
      <p>{info.dumps > 0 ? t('crash.bodyDumps', { n: String(info.dumps) }) : t('crash.bodyUnclean')}</p>
      <p className="small muted">{t('crash.privacy')}</p>
    </Dialog>
  );
}
