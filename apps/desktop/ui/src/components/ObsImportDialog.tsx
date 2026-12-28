import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { BridgeError } from '../protocol/bridge';
import { useLang, useT, type MessageKey } from '../i18n';
import type { HotkeyBinding, HotkeyState, ObsImportResult, ObsReportEntry, ObsScan } from '../protocol/types';
import { Badge, type BadgeTone } from './ui/Badge';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

const TONES: Record<ObsReportEntry['status'], BadgeTone> = { ok: 'ok', partial: 'warn', unsupported: 'danger', manual: 'info' };
const STATUSES = ['ok', 'partial', 'unsupported', 'manual'] as const;

/**
 * Import of OBS Studio settings (Phase 6.2, docs/34). The host reads the OBS folder read only and
 * converts what this program supports; the preview shows the result before anything is saved. The import
 * creates NEW profile / scene collection / presets and never changes existing ones; applying the
 * new profile is a separate, explicit step. Stream keys are not read.
 */
export function ObsImportDialog({ onClose, autoPreview = false, onHotkeys }: { onClose: () => void; autoPreview?: boolean; onHotkeys: (b: HotkeyBinding[]) => void }) {
  const { bridge, state, run } = useApp();
  const t = useT();
  const lang = useLang();
  const [path, setPath] = useState(''); // '' = the default place of OBS
  const [scan, setScan] = useState<ObsScan | null>(null);
  const [profile, setProfile] = useState('');
  const [collection, setCollection] = useState('');
  const [report, setReport] = useState<ObsImportResult | null>(null);
  const [done, setDone] = useState<ObsImportResult | null>(null);
  const [hideOk, setHideOk] = useState(true);
  const [withKeys, setWithKeys] = useState(false);
  const [withDocks, setWithDocks] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const live =
    Object.values(state.outputs).some((o) => ['Streaming', 'Reconnecting', 'Connecting', 'Starting'].includes(o.state)) ||
    (state.recording !== null && state.recording.state !== 'Idle' && state.recording.state !== 'Failed');

  // The request part only sets state from callbacks (not synchronously inside the effect that starts it).
  const load = useCallback(
    (p: string) =>
      bridge
        .request<ObsScan>('obs.scan', p ? { path: p } : {})
        .then((s) => {
          setScan(s);
          let sel = { profile: s.profiles[0]?.key ?? '', collection: s.collections[0]?.key ?? '' };
          if (autoPreview) {
            // Diagnostics only (screenshots): the Test Profile + Show collection are previewed at once.
            sel = { profile: s.profiles.find((x) => x.name === 'Test Profile')?.key ?? sel.profile, collection: s.collections.find((x) => x.name === 'Show')?.key ?? sel.collection };
            bridge.request<ObsImportResult>('obs.preview', sel, 120000).then(setReport).catch(() => undefined);
          }
          setProfile(sel.profile);
          setCollection(sel.collection);
        })
        .catch((e: unknown) => {
          setScan(null);
          setError(describeError(lang, e));
        })
        .finally(() => setBusy(false)),
    [bridge, lang, autoPreview],
  );
  const doScan = (p: string) => {
    setBusy(true);
    setError('');
    setReport(null);
    setDone(null);
    void load(p);
  };
  useEffect(() => {
    void load('');
  }, [load]);

  const pickPath = (mode: 'dir' | 'open') => {
    bridge
      .request<{ path: string }>('dialog.openFile', mode === 'open' ? { mode, filter: 'OBS scene collection (*.json)' } : { mode }, 600000)
      .then((r) => {
        setPath(r.path);
        doScan(r.path);
      })
      .catch((e: unknown) => {
        if (!(e instanceof BridgeError && e.message.startsWith('cancelled|'))) setError(describeError(lang, e));
      });
  };

  const params = { ...(path ? { path } : {}), ...(profile ? { profile } : {}), ...(collection ? { collection } : {}) };
  const call = (cmd: 'obs.preview' | 'obs.import') => {
    setBusy(true);
    setError('');
    bridge
      .request<ObsImportResult>(cmd, cmd === 'obs.import' ? { ...params, hotkeys: withKeys, docks: withDocks } : params, 120000)
      .then(async (r) => {
        if (cmd === 'obs.preview') return setReport(r);
        setDone(r);
        if (r.hotkeysAdded) onHotkeys((await bridge.request<HotkeyState>('hotkey.get')).bindings);
      })
      .catch((e: unknown) => setError(describeError(lang, e)))
      .finally(() => setBusy(false));
  };

  const noteText = (e: ObsReportEntry) => {
    if (!e.note) return '';
    const bar = e.note.indexOf('|');
    const code = bar < 0 ? e.note : e.note.slice(0, bar);
    const detail = bar < 0 ? '' : e.note.slice(bar + 1);
    const key = `obs.note.${code}` as MessageKey;
    const text = t(key, { d: detail });
    return text === key ? e.note : text; // plain ids (types, encoders) are shown as they are
  };
  const sum = (done ?? report)?.summary;
  const shown = ((done ?? report)?.entries ?? []).filter((e) => !(hideOk && e.status === 'ok'));
  const nothing = !profile && !collection;

  return (
    <Dialog
      title={t('obs.title')}
      className="obs-import"
      actions={
        <>
          {done?.profileId && (
            <Button
              variant="primary"
              disabled={busy || live}
              title={live ? t('reason.on_air') : undefined}
              onClick={() => void run('profile.apply', { id: done.profileId }).then(onClose)}
              data-testid="obs-apply"
            >
              {t('obs.applyProfile')}
            </Button>
          )}
          {!done && (
            <>
              <Button disabled={busy || nothing} onClick={() => call('obs.preview')} data-testid="obs-preview">
                {t('obs.preview')}
              </Button>
              <Button variant="primary" disabled={busy || nothing || !report} onClick={() => call('obs.import')} data-testid="obs-import">
                {t('obs.import')}
              </Button>
            </>
          )}
          <Button onClick={onClose}>{t('obs.close')}</Button>
        </>
      }
    >
      <p className="small muted">{t('obs.intro')}</p>
      <div className="obs-import__row">
        <Button small disabled={busy} onClick={() => { setPath(''); doScan(''); }}>
          {t('obs.auto')}
        </Button>
        <Button small disabled={busy} onClick={() => pickPath('dir')}>
          {t('obs.pickFolder')}
        </Button>
        <Button small disabled={busy} onClick={() => pickPath('open')}>
          {t('obs.pickFile')}
        </Button>
        <span className="small muted">{path || t('obs.defaultPlace')}</span>
      </div>
      {error && <p className="small warning" role="alert" data-testid="obs-error">{error}</p>}
      {scan?.error && <p className="small warning" data-testid="obs-scan-error">{t(`obs.err.${scan.error.split('|')[0]}` as MessageKey)}</p>}
      {scan && !scan.error && (
        <div className="obs-import__pick">
          <label className="small">
            {t('obs.profile')}
            <select value={profile} disabled={busy || !!done} onChange={(e) => { setProfile(e.target.value); setReport(null); }} data-testid="obs-profile">
              <option value="">{t('obs.skip')}</option>
              {scan.profiles.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="small">
            {t('obs.collection')}
            <select value={collection} disabled={busy || !!done} onChange={(e) => { setCollection(e.target.value); setReport(null); }} data-testid="obs-collection">
              <option value="">{t('obs.skip')}</option>
              {scan.collections.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {sum && (
        <div data-testid="obs-report">
          <p className="small">
            {done ? <strong>{t('obs.done', { name: done.profileName || done.collectionName })}</strong> : <strong>{t('obs.previewTitle')}</strong>}{' '}
            {t('obs.counts', { scenes: sum.scenes, sources: sum.sources })}
          </p>
          <div className="obs-import__sum">
            {STATUSES.map((s) => (
              <Badge key={s} tone={TONES[s]} title={t(`obs.statusHint.${s}`)}>
                {t(`obs.status.${s}`)} {sum[s]}
              </Badge>
            ))}
            <label className="small">
              <input type="checkbox" checked={hideOk} onChange={(e) => setHideOk(e.target.checked)} /> {t('obs.hideOk')}
            </label>
          </div>
          {(report ?? done)?.collectionError && <p className="small warning">{t('obs.collectionFailed', { d: (report ?? done)?.collectionError ?? '' })}</p>}
          {(report ?? done)?.profileError && <p className="small warning">{t('obs.profileFailed', { d: (report ?? done)?.profileError ?? '' })}</p>}
          <div className="obs-import__list">
            <table className="small">
              <tbody>
                {shown.map((e, i) => (
                  <tr key={i}>
                    <td>
                      <Badge tone={TONES[e.status]}>{t(`obs.status.${e.status}`)}</Badge>
                    </td>
                    <td className="muted">{t(`obs.area.${e.area}` as MessageKey)}</td>
                    <td>{e.item}</td>
                    <td className="muted">{noteText(e)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {sum.truncated && <p className="small muted">{t('obs.truncated')}</p>}
          </div>
          {!done && (
            <>
              <label className="small">
                <input type="checkbox" checked={withKeys} onChange={(e) => setWithKeys(e.target.checked)} data-testid="obs-with-hotkeys" /> {t('b5.obs.hotkeys')}
              </label>
              <label className="small">
                <input type="checkbox" checked={withDocks} onChange={(e) => setWithDocks(e.target.checked)} data-testid="obs-with-docks" /> {t('b5.obs.docks')}
              </label>
            </>
          )}
          {done && (withKeys || withDocks) && <p className="small">{t('b5.obs.added', { keys: done.hotkeysAdded ?? 0, docks: done.docksAdded ?? 0 })}</p>}
          {!done && <p className="small muted">{t('obs.newOnly')}</p>}
          {done && <p className="small muted">{t('obs.applyHint')}</p>}
        </div>
      )}
    </Dialog>
  );
}
