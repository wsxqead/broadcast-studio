import { useState, useSyncExternalStore } from 'react';
import { useApp } from '../app/context';
import type { AccessStatus, CollabController, ExternalSettings } from '../app/collab';
import { useT, type MessageKey } from '../i18n';
import { ko } from '../i18n/ko';
import { Button } from './ui/Button';

/** Outside access of the local server: the certificate, the addresses and TURN. Applied when the server starts. */
export function AccessSettings({ controller }: { controller: CollabController }) {
  const t = useT();
  const { bridge } = useApp();
  const { config, access, checking } = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const [edit, setEdit] = useState<ExternalSettings>({});
  if (!config) return null;
  const value: ExternalSettings = { port: 7443, turn: true, turnTlsPort: 443, ...config.external, ...edit };
  const change = (next: ExternalSettings) => setEdit({ ...edit, ...next });
  const save = () => controller.saveServer({ external: value }).then((ok) => ok && setEdit({}));
  const browse = async (field: 'cert' | 'key') => {
    const picked = await bridge
      .request<{ path: string }>('dialog.openFile', { mode: 'open', filter: 'PEM (*.pem *.crt *.cer *.key);;All Files (*.*)' }, 600000)
      .catch(() => ({ path: '' }));
    if (picked.path) change({ [field]: picked.path });
  };
  const text = (field: 'host' | 'cert' | 'key' | 'publicIp', label: MessageKey, pick?: 'cert' | 'key') => (
    <label className="small">
      {t(label)}
      <span className="collab-row">
        <input className="ui-input grow" data-testid={`access-${field}`} autoComplete="off" value={value[field] ?? ''} onChange={(e) => change({ [field]: e.target.value.trim() })} />
        {pick && (
          <Button small onClick={() => void browse(pick)}>
            {t('collab.access.browse')}
          </Button>
        )}
      </span>
    </label>
  );
  const number = (field: 'port' | 'turnTlsPort', label: MessageKey) => (
    <label className="small">
      {t(label)}
      <input className="ui-input" data-testid={`access-${field}`} type="number" min={0} max={65535} value={value[field] ?? 0} onChange={(e) => change({ [field]: Math.max(0, Math.min(65535, Number(e.target.value) || 0)) })} />
    </label>
  );
  const addresses = access?.addresses ?? [];
  return (
    <fieldset className="prop__group">
      <legend className="small">{t('collab.access.title')}</legend>
      <label className="collab-check small">
        <input type="checkbox" data-testid="access-enabled" checked={!!value.enabled} onChange={(e) => change({ enabled: e.target.checked })} />
        {t('collab.access.enable')}
      </label>
      {value.enabled && (
        <>
          <p className="small muted">{t('collab.access.hint')}</p>
          {text('host', 'collab.access.host')}
          {text('cert', 'collab.access.cert', 'cert')}
          {text('key', 'collab.access.key', 'key')}
          {number('port', 'collab.access.port')}
          <label className="small">
            {t('collab.access.lan')}
            <select className="ui-input" data-testid="access-lanIp" value={value.lanIp ?? ''} onChange={(e) => change({ lanIp: e.target.value })}>
              <option value="">{t('collab.access.lan.auto')}</option>
              {value.lanIp && !addresses.some((a) => a.address === value.lanIp) && <option value={value.lanIp}>{value.lanIp}</option>}
              {addresses.map((a) => (
                <option key={a.address} value={a.address}>
                  {a.address} — {a.name}
                  {a.virtual ? ` (${t('collab.access.virtual')})` : ''}
                </option>
              ))}
            </select>
          </label>
          {text('publicIp', 'collab.access.public')}
          <label className="collab-check small">
            <input type="checkbox" checked={value.turn !== false} onChange={(e) => change({ turn: e.target.checked })} />
            {t('collab.access.turn')}
          </label>
          {value.turn !== false && number('turnTlsPort', 'collab.access.turnTls')}
        </>
      )}
      <div className="collab-row">
        <Button small data-testid="access-save" onClick={() => void save()}>
          {t('collab.server.save')}
        </Button>
        <Button small data-testid="access-check" disabled={checking || !config.bundled} onClick={() => void save().then(() => controller.checkAccess())}>
          {t(checking ? 'collab.access.checking' : 'collab.access.check')}
        </Button>
      </div>
      <AccessReport controller={controller} />
    </fieldset>
  );
}

/** What the running server found: problems, how far participants can come, and the ports to open. */
export function AccessReport({ controller }: { controller: CollabController }) {
  const t = useT();
  const { access } = useSyncExternalStore(controller.subscribe, controller.snapshot);
  if (!access?.enabled) return null;
  const known = (key: string, fallback: string) => (key in ko ? t(key as MessageKey) : fallback);
  const lines = (codes: string[], group: string, style: string) =>
    codes.map((code) => (
      <p key={code} className={`small ${style}`}>
        {known(`collab.access.${group}.${code}`, code)}
      </p>
    ));
  return (
    <div data-testid="access-report">
      {lines(access.problems, 'problem', 'output__error')}
      {lines(access.warnings, 'warn', 'output__error')}
      {access.active ? <Open access={access} /> : <p className="small output__error">{t('collab.access.off')}</p>}
    </div>
  );
}

function Open({ access }: { access: AccessStatus }) {
  const t = useT();
  const reach = `collab.access.reach.${access.reach}` as MessageKey;
  return (
    <>
      <p className="small">
        {access.url} — {access.lanIp}
      </p>
      {access.trusted === false && (
        <p className="small output__error" data-testid="access-untrusted">
          {t('collab.access.untrusted')} ({access.trustError})
        </p>
      )}
      {access.trusted === true && <p className="small">{t('collab.access.trusted')}</p>}
      {access.dnsOk === false && <p className="small output__error">{t('collab.access.dns')}</p>}
      {reach in ko && <p className="small" data-testid="access-reach">{t(reach)}</p>}
      {access.externalLivekit && <p className="small muted">{t('collab.access.externalLivekit')}</p>}
      <p className="small">{t(access.remoteSeenAt ? 'collab.access.seen' : 'collab.access.unseen')}</p>
      <details>
        <summary className="small">{t('collab.access.ports')}</summary>
        <ul className="list small">
          {access.ports?.map((p) => (
            <li key={`${p.protocol}${p.port}`}>
              {p.port}/{p.protocol}
              {p.to && p.to !== p.port ? ` → ${p.to}` : ''} — {t(`collab.access.use.${p.use}` as MessageKey)}
            </li>
          ))}
        </ul>
        <p className="small muted">{t('collab.access.notChanged')}</p>
      </details>
    </>
  );
}
