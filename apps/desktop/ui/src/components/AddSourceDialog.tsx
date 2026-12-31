import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT, type MessageKey } from '../i18n';
import type { AudioDevices, SourceCategory, SourceSummary, SourceType } from '../protocol/types';
import { deviceOptions } from './AudioDeviceSettings';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { nextName } from './ScenePanel';

const CAPTURE: readonly SourceCategory[] = ['display', 'window', 'game', 'camera', 'decklink', 'aja'];
// Phase 5.4: sources that capture a real device's or program's sound.
const AUDIO_DEVICE: readonly SourceCategory[] = ['audioInput', 'audioOutput'];

/** Picker groups (Phase 12): by what the user wants to show, not by libobs plugin. */
const GROUPS: { id: 'capture' | 'media' | 'web' | 'audio' | 'other'; categories: readonly SourceCategory[] }[] = [
  { id: 'capture', categories: ['display', 'window', 'game', 'camera', 'decklink', 'aja'] },
  { id: 'media', categories: ['image', 'slideshow', 'media', 'playlist', 'text', 'color'] },
  { id: 'web', categories: ['browser'] },
  { id: 'audio', categories: ['audioInput', 'audioOutput', 'audioProcess'] },
  { id: 'other', categories: ['plugin', 'scene'] },
];

export function typeLabel(t: (k: MessageKey) => string, type: Pick<SourceType, 'category' | 'name'>): string {
  const key = `srcType.${type.category}` as MessageKey;
  const text = t(key);
  return text === key ? type.name : text;
}

/**
 * Source type picker, then "new source" (name) or "existing source" (shared).
 * The host offers only its allow-listed types (source.types) and checks
 * nested scenes for cycles.
 */
export function AddSourceDialog({
  sceneId,
  onClose,
  onCreated,
  onAdded,
}: {
  sceneId: string;
  onClose: () => void;
  /** A new input was created: the caller opens its properties. */
  onCreated: (sourceId: string, itemId: number) => void;
  /** An existing source (or scene) was added. */
  onAdded: (itemId: number) => void;
}) {
  const { bridge, dispatch } = useApp();
  const t = useT();
  const lang = useLang();
  const [types, setTypes] = useState<SourceType[]>([]);
  const [all, setAll] = useState<SourceSummary[]>([]);
  const [type, setType] = useState<SourceType | null>(null);
  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const [name, setName] = useState('');
  const [existing, setExisting] = useState('');
  const [busy, setBusy] = useState(false);
  const [devices, setDevices] = useState<AudioDevices | null>(null);
  const [device, setDevice] = useState('default');
  const [query, setQuery] = useState('');

  useEffect(() => {
    void Promise.all([
      bridge.request<{ types: SourceType[] }>('source.types').then((r) => setTypes(r.types)),
      bridge.request<{ sources: SourceSummary[] }>('source.listAll').then((r) => setAll(r.sources)),
    ]).catch((e: unknown) => dispatch({ type: 'notice', level: 'error', text: describeError(lang, e), at: Date.now() }));
  }, [bridge, dispatch, lang]);

  const candidates = useMemo(
    () => (type ? all.filter((s) => (type.category === 'scene' ? s.isScene && s.id !== sceneId : s.type === type.id)) : []),
    [all, type, sceneId],
  );

  const choose = (ty: SourceType) => {
    setType(ty);
    const label = typeLabel(t, ty);
    setName(nextName((n) => (n === 1 ? label : `${label} ${n}`), all.map((s) => s.name)));
    const sceneMode = ty.category === 'scene';
    setMode(sceneMode ? 'existing' : 'new');
    setExisting('');
    if (AUDIO_DEVICE.includes(ty.category)) {
      setDevice('default');
      // Device names only (the host reads Windows' list; nothing is opened).
      void bridge.request<AudioDevices>('audio.devices').then(setDevices, () => setDevices(null));
    }
  };

  const fail = (e: unknown) => {
    dispatch({ type: 'notice', level: 'error', text: describeError(lang, e), at: Date.now() });
    setBusy(false);
  };
  const submit = () => {
    if (!type || busy) return;
    setBusy(true);
    if (mode === 'new') {
      bridge
        .request<{ sourceId: string; itemId: number }>('source.create', {
          sceneId,
          type: type.id,
          name: name.trim(),
          // The chosen device goes into the creation (no other device is opened first).
          ...(AUDIO_DEVICE.includes(type.category) ? { settings: { device_id: device } } : {}),
        })
        .then((r) => {
          onClose();
          onCreated(r.sourceId, r.itemId);
        })
        .catch(fail);
    } else {
      bridge
        .request<{ itemId: number }>('source.addExisting', { sceneId, sourceId: existing })
        .then((r) => {
          onClose();
          onAdded(r.itemId);
        })
        .catch(fail);
    }
  };
  const canSubmit = !!type && !busy && (mode === 'new' ? name.trim().length > 0 && [...name.trim()].length <= 64 : existing !== '');

  return (
    <Dialog
      title={t('addSource.title')}
      className="ui-dialog--wide add-source"
      actions={
        <>
          {type && (
            <Button className="grow-left" onClick={() => setType(null)}>
              {t('addSource.back')}
            </Button>
          )}
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!canSubmit} onClick={submit} data-testid="add-source-submit">
            {t('addSource.add')}
          </Button>
        </>
      }
    >
      {!type ? (
        <>
          <input
            className="ui-input add-source__search"
            type="search"
            autoFocus
            value={query}
            placeholder={t('addSource.search')}
            aria-label={t('addSource.search')}
            data-testid="type-search"
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="add-source__groups" data-testid="type-grid">
            {GROUPS.map((g) => {
              const list = types.filter((ty) => g.categories.includes(ty.category) && typeLabel(t, ty).toLowerCase().includes(query.trim().toLowerCase()));
              if (list.length === 0) return null;
              return (
                <section key={g.id} className="add-source__group">
                  <h5 className="add-source__group-title">{t(`addSource.cat.${g.id}`)}</h5>
                  <div className="type-grid">
                    {list.map((ty) => {
                      const disabled = !ty.available || ty.deferred;
                      return (
                        <button
                          key={ty.id || ty.category}
                          type="button"
                          className="type-grid__item"
                          disabled={disabled}
                          onClick={() => choose(ty)}
                          data-category={ty.category}
                        >
                          <span>{typeLabel(t, ty)}</span>
                          {disabled && <span className="small muted">{ty.deferred ? t('addSource.deferred') : t('addSource.unavailable')}</span>}
                        </button>
                      );
                    })}
                  </div>
                </section>
              );
            })}
            {types.length > 0 && !types.some((ty) => typeLabel(t, ty).toLowerCase().includes(query.trim().toLowerCase())) && <p className="small muted">{t('sources.noMatch')}</p>}
          </div>
        </>
      ) : (
        <div className="add-source__form">
          <h4>{typeLabel(t, type)}</h4>
          {type.category === 'browser' && (
            <p className="small muted" data-testid="browser-source-hint">
              {t('p16.source.hint')}
            </p>
          )}
          {type.category !== 'scene' && (
            <label className="radio-row">
              <input type="radio" checked={mode === 'new'} onChange={() => setMode('new')} />
              {t('addSource.new')}
            </label>
          )}
          {mode === 'new' && (
            <label className="cfg-field">
              <span className="small muted">{t('addSource.name')}</span>
              <input
                className="ui-input"
                value={name}
                maxLength={64}
                autoFocus
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && canSubmit && submit()}
              />
            </label>
          )}
          {type.category !== 'scene' && (
            <label className="radio-row">
              <input type="radio" checked={mode === 'existing'} onChange={() => setMode('existing')} disabled={candidates.length === 0} />
              {t('addSource.existing')}
            </label>
          )}
          {mode === 'existing' &&
            (candidates.length === 0 ? (
              <p className="small muted">{t('addSource.noExisting')}</p>
            ) : (
              <ul className="list existing-list">
                {candidates.map((s) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      className={`list__item${existing === s.id ? ' list__item--selected' : ''}`}
                      aria-pressed={existing === s.id}
                      onClick={() => setExisting(s.id)}
                    >
                      {s.name}
                    </button>
                  </li>
                ))}
              </ul>
            ))}
          <p className="small muted">{type.category === 'scene' ? t('addSource.sceneHint') : t('addSource.sharedHint')}</p>
          {CAPTURE.includes(type.category) && <p className="small warning">{t('addSource.captureHint')}</p>}
          {mode === 'new' && AUDIO_DEVICE.includes(type.category) && (
            <label className="cfg-field">
              <span className="small muted">{t('addSource.device')}</span>
              <select className="ui-input" value={device} onChange={(e) => setDevice(e.target.value)} data-testid="add-source-device">
                {deviceOptions(device, (type.category === 'audioInput' ? devices?.inputs : devices?.outputs) ?? [], {
                  def: t('audio.deviceDefault'),
                  missing: (id) => t('audio.deviceMissingId', { id }),
                }).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {(AUDIO_DEVICE.includes(type.category) || type.category === 'audioProcess') && (
            <p className="small warning">{type.category === 'audioProcess' ? t('addSource.processHint') : t('addSource.audioHint')}</p>
          )}
        </div>
      )}
    </Dialog>
  );
}
