import { useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { dockErrorFix, dockUrlWarnings, normalizeDockUrl, urlOrigin } from '../app/dockUrl';
import { useLang, useT, type MessageKey } from '../i18n';
import type { DockHiddenPolicy, DockInfo, DockList, DockSide, DockStorage } from '../protocol/types';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

/** http(s) with a host, no spaces and no user:password (the host checks the same). */
export function dockUrlValid(url: string): boolean {
  if (!/^https?:\/\/[^\s/?#@:][^\s]*$/i.test(url.trim()) || url.length > 2048) return false;
  const authority = url.trim().replace(/^https?:\/\//i, '').split(/[/?#]/)[0];
  return authority.length > 0 && !authority.includes('@');
}

type Placement = DockSide | 'float';
interface Form {
  name: string;
  url: string;
  storage: DockStorage;
  hiddenPolicy: DockHiddenPolicy;
  placement: Placement;
  muted: boolean;
}

type Preset = 'custom' | 'chat' | 'admin' | 'helper';
// Phase 16: a purpose fills only the name and placement (never an address: unverified platform URLs are not shipped).
const PRESET_PLACEMENT: Record<Exclude<Preset, 'custom'>, Placement> = { chat: 'right', admin: 'float', helper: 'right' };

const emptyForm: Form = { name: '', url: 'https://', storage: 'shared', hiddenPolicy: 'keep', placement: 'right', muted: true };

function formOf(d: DockInfo): Form {
  return { name: d.name, url: d.url, storage: d.storage, hiddenPolicy: d.hiddenPolicy, placement: d.floating ? 'float' : d.side, muted: d.muted };
}

function paramsOf(f: Form): Record<string, unknown> {
  return {
    name: f.name.trim(),
    url: f.url.trim(),
    storage: f.storage,
    hiddenPolicy: f.hiddenPolicy,
    floating: f.placement === 'float',
    ...(f.placement !== 'float' && { side: f.placement }),
    muted: f.muted,
  };
}

/**
 * Browser docks of the active workspace (Phase 5.5): user web pages such as a
 * chat or an alerts dashboard, shown beside the control UI and never part of
 * the broadcast. A modal dialog (the preview and the docks are hidden while it
 * is open).
 */
export function DockManager({ initial, onClose }: { initial?: string; onClose: () => void }) {
  const { bridge, state } = useApp();
  const t = useT();
  const lang = useLang();
  const docks = state.docks?.docks ?? [];
  const [selected, setSelected] = useState<string | 'new' | null>(initial ?? (docks[0]?.id ?? 'new'));
  const current = docks.find((d) => d.id === selected) ?? null;
  const [form, setForm] = useState<Form>(current ? formOf(current) : emptyForm);
  const [msg, setMsg] = useState<{ level: 'error' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'remove' | 'clear' | null>(null);
  const [reveal, setReveal] = useState(false);
  const [fixed, setFixed] = useState(false);

  // Another dock (or "new"): its values in the form. `list`: a fresher list from a command result.
  const choose = (id: string | 'new', list: readonly DockInfo[] = docks) => {
    setSelected(id);
    const d = list.find((x) => x.id === id);
    setForm(d ? formOf(d) : emptyForm);
    setConfirm(null);
    setReveal(false);
    setFixed(false);
  };
  const applyPreset = (p: Preset) => {
    if (p === 'custom') return;
    setForm((f) => ({ ...f, name: f.name.trim() === '' ? t(`p16.preset.${p}` as MessageKey) : f.name, placement: PRESET_PLACEMENT[p] }));
  };
  // An existing dock's address stays hidden until asked for (it can hold a secret); a new one is typed in the open.
  const maskUrl = selected !== 'new' && !reveal;
  const tidyUrl = () => {
    const n = normalizeDockUrl(form.url);
    if (n !== form.url) {
      setForm((f) => ({ ...f, url: n }));
      setFixed(true);
    }
  };

  const call = async <T,>(cmd: 'dock.create' | 'dock.update' | 'dock.remove' | 'dock.duplicate' | 'dock.clearData', params: Record<string, unknown>) => {
    setBusy(true);
    try {
      const r = await bridge.request<T>(cmd, params);
      setMsg(null);
      return r;
    } catch (e) {
      setMsg({ level: 'error', text: describeError(lang, e) });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const urlOk = dockUrlValid(normalizeDockUrl(form.url));
  const warnings = urlOk ? dockUrlWarnings(normalizeDockUrl(form.url)) : [];
  const origin = urlOk ? urlOrigin(normalizeDockUrl(form.url)) : '';
  const nameOk = form.name.trim().length > 0 && form.name.trim().length <= 64;
  const save = async () => {
    if (selected === 'new') {
      const r = await call<DockList & { id: string }>('dock.create', paramsOf({ ...form, url: normalizeDockUrl(form.url) }));
      if (r) choose(r.id, r.docks);
    } else if (current) {
      const r = await call('dock.update', { id: current.id, ...paramsOf({ ...form, url: normalizeDockUrl(form.url) }) });
      if (r) setMsg({ level: 'info', text: t('docks.saved') });
    }
  };
  const shared = current ? docks.filter((d) => d.storage === 'shared').length : 0;

  return (
    <Dialog
      className="ui-dialog--wide"
      title={t('docks.title')}
      actions={
        <>
          <span className="grow small muted cfg-msg" data-level={msg?.level}>
            {msg?.text ?? t('docks.workspaceHint')}
          </span>
          <Button onClick={onClose}>{t('common.close')}</Button>
        </>
      }
    >
      <div className="cfg" data-testid="dock-manager">
        <div className="cfg-body">
          <div className="cfg-list">
            <ul className="list">
              {docks.map((d) => (
                <li key={d.id}>
                  <button type="button" className={`list__item${d.id === selected ? ' list__item--selected' : ''}`} onClick={() => choose(d.id)}>
                    {d.name} {!d.visible && <Badge>{t('docks.hidden')}</Badge>} {d.floating && <Badge tone="info">{t('docks.floating')}</Badge>}
                  </button>
                </li>
              ))}
            </ul>
            <div className="cfg-actions">
              <Button small disabled={busy || docks.length >= (state.docks?.maxDocks ?? 16)} onClick={() => choose('new')}>
                {t('docks.new')}
              </Button>
              <Button small disabled={busy || !current} onClick={() => current && void call<DockList & { id: string }>('dock.duplicate', { id: current.id }).then((r) => r && choose(r.id, r.docks))}>
                {t('cfg.duplicate')}
              </Button>
              <Button small variant="danger" disabled={busy || !current} onClick={() => setConfirm('remove')}>
                {t('cfg.delete')}
              </Button>
            </div>
          </div>
          <div className="cfg-form">
            <div className="p16-guide" data-testid="dock-purpose-guide">
              <p className="small">
                <strong>{t('p16.guide.title')}</strong>
              </p>
              <p className="small muted">{t('p16.guide.dock')}</p>
              <p className="small muted">{t('p16.guide.source')}</p>
            </div>
            {selected === 'new' && (
              <>
                <label className="cfg-field">
                  <span className="cfg-field__label small muted">{t('p16.preset.label')}</span>
                  <select value="custom" data-testid="dock-preset" onChange={(e) => applyPreset(e.target.value as Preset)}>
                    <option value="custom">{t('p16.preset.custom')}</option>
                    <option value="chat">{t('p16.preset.chat')}</option>
                    <option value="admin">{t('p16.preset.admin')}</option>
                    <option value="helper">{t('p16.preset.helper')}</option>
                  </select>
                </label>
                <p className="small muted">{t('p16.preset.hint')}</p>
              </>
            )}
            <label className="cfg-field">
              <span className="cfg-field__label small muted">{t('docks.name')}</span>
              <input type="text" value={form.name} maxLength={64} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label className="cfg-field">
              <span className="cfg-field__label small muted">{t('docks.url')}</span>
              <input
                type={maskUrl ? 'password' : 'text'}
                value={form.url}
                maxLength={2048}
                spellCheck={false}
                autoComplete="off"
                data-testid="dock-url"
                onChange={(e) => {
                  setFixed(false);
                  setForm({ ...form, url: e.target.value });
                }}
                onBlur={tidyUrl}
              />
            </label>
            {selected !== 'new' && (
              <div className="cfg-actions">
                <Button small onClick={() => setReveal(!reveal)}>
                  {reveal ? t('p16.url.hide') : t('p16.url.show')}
                </Button>
              </div>
            )}
            {maskUrl && <p className="small muted">{t('p16.url.masked')}</p>}
            {fixed && <p className="small muted">{t('p16.url.fixed')}</p>}
            {!urlOk && <p className="small warning">{t('docks.urlHint')}</p>}
            {origin && (
              <p className="small muted" data-testid="dock-origin">
                {t('p16.url.origin')}: {origin}
              </p>
            )}
            {warnings.map((w) => (
              <p key={w} className="small warning">
                {t(`p16.warn.${w}` as MessageKey)}
              </p>
            ))}
            <label className="cfg-field">
              <span className="cfg-field__label small muted">{t('docks.placement')}</span>
              <select value={form.placement} onChange={(e) => setForm({ ...form, placement: e.target.value as Placement })}>
                <option value="right">{t('docks.placement.right')}</option>
                <option value="left">{t('docks.placement.left')}</option>
                <option value="float">{t('docks.placement.float')}</option>
              </select>
            </label>
            <label className="cfg-field">
              <span className="cfg-field__label small muted">{t('docks.storage')}</span>
              <select value={form.storage} onChange={(e) => setForm({ ...form, storage: e.target.value as DockStorage })}>
                <option value="shared">{t('docks.storage.shared')}</option>
                <option value="isolated">{t('docks.storage.isolated')}</option>
              </select>
            </label>
            <p className="small muted">{t(`docks.storageHint.${form.storage}` as MessageKey)}</p>
            <label className="cfg-field">
              <span className="cfg-field__label small muted">{t('docks.hiddenPolicy')}</span>
              <select value={form.hiddenPolicy} onChange={(e) => setForm({ ...form, hiddenPolicy: e.target.value as DockHiddenPolicy })}>
                <option value="keep">{t('docks.hidden.keep')}</option>
                <option value="unload">{t('docks.hidden.unload')}</option>
              </select>
            </label>
            <label className="cfg-row">
              <input type="checkbox" checked={!form.muted} onChange={(e) => setForm({ ...form, muted: !e.target.checked })} />
              <span>{t('docks.allowAudio')}</span>
            </label>
            <p className="small muted">{t('docks.audioHint')}</p>
            <p className="small muted">{t('docks.securityHint')}</p>
            <div className="cfg-actions">
              <Button variant="primary" disabled={busy || !urlOk || !nameOk} onClick={() => void save()}>
                {selected === 'new' ? t('docks.add') : t('cfg.save')}
              </Button>
              {current && (
                <Button disabled={busy} onClick={() => void call('dock.update', { id: current.id, visible: !current.visible })}>
                  {current.visible ? t('docks.hide') : t('docks.show')}
                </Button>
              )}
              {current && (
                <Button disabled={busy || !current.live} onClick={() => setConfirm('clear')}>
                  {t('docks.clearData')}
                </Button>
              )}
            </div>
            {current && confirm === 'clear' && (
              <div className="cfg-confirm">
                <p className="small warning">{current.storage === 'shared' ? t('docks.clearShared', { n: shared }) : t('docks.clearIsolated')}</p>
                <Button
                  small
                  variant="danger"
                  disabled={busy}
                  onClick={() => void call('dock.clearData', { id: current.id }).then((r) => r && (setConfirm(null), setMsg({ level: 'info', text: t('docks.cleared') })))}
                >
                  {t('docks.clearData')}
                </Button>{' '}
                <Button small onClick={() => setConfirm(null)}>
                  {t('common.cancel')}
                </Button>
              </div>
            )}
            {current && confirm === 'remove' && (
              <div className="cfg-confirm">
                <p className="small warning">{current.storage === 'isolated' ? t('docks.removeIsolated') : t('docks.removeShared')}</p>
                <Button
                  small
                  variant="danger"
                  disabled={busy}
                  onClick={() => void call('dock.remove', { id: current.id }).then((r) => r && choose(docks.find((d) => d.id !== current.id)?.id ?? 'new'))}
                >
                  {t('cfg.delete')}
                </Button>{' '}
                <Button small onClick={() => setConfirm(null)}>
                  {t('common.cancel')}
                </Button>
              </div>
            )}
            {current && (
              <p className="small muted">
                {t('docks.state')}: {t(`docks.status.${current.status}` as MessageKey)}
                {current.error && ` (${current.error})`}
                {current.blocked && ` · ${t('docks.lastBlocked')}: ${t(`docks.blocked.${current.blocked}` as MessageKey)} ×${current.blockedCount}`}
                {current.audioPlaying && ` · ${current.muted ? t('docks.audioMuted') : t('docks.audioPlaying')}`}
              </p>
            )}
            {current && (current.status === 'failed' || current.status === 'crashed') && (
              <p className="small warning" data-testid="dock-fix">
                {t(`p16.fix.${dockErrorFix(current.error)}` as MessageKey)}{' '}
                <Button small onClick={() => void bridge.request('dock.navigate', { id: current.id, action: 'reload' }).catch(() => undefined)}>
                  {t('p16.reloadNow')}
                </Button>
              </p>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
