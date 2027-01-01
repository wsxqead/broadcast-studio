import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { chordOf, firstDuplicate, formatChord, needsModifier } from '../app/hotkeys';
import { useLang, useT, type MessageKey } from '../i18n';
import { HOTKEY_ACTIONS, type HotkeyAction, type HotkeyBinding, type HotkeyState, type SourceSummary } from '../protocol/types';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { filterArg, itemArg } from '../app/toggles';

const NEEDS_ARG: readonly HotkeyAction[] = ['scene.select', 'audio.toggleMute', 'media.playPause', 'media.restart', 'audio.pushToTalk', 'audio.pushToMute', 'source.toggle', 'filter.toggle', 'screenshot.source', 'transition.quick', 'audio.mute', 'audio.unmute', 'media.stop', 'media.next', 'media.previous', 'source.show', 'source.hide', 'item.toggle', 'engine.hotkey'];

/**
 * Keyboard shortcuts (Phase 5.5). Each row: action (+ scene / audio channel),
 * key chord (press it while "set key" waits), and "global" (works while
 * another program has the focus; registered with Windows only when ticked).
 * The host checks the list (reserved editor keys, duplicates) and reports
 * global chords another program already owns.
 */
export function HotkeyDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (s: HotkeyState) => void }) {
  const { bridge, state } = useApp();
  const t = useT();
  const lang = useLang();
  const [rows, setRows] = useState<HotkeyBinding[]>([]);
  const [results, setResults] = useState<HotkeyState['results']>([]);
  const [capture, setCapture] = useState<number | null>(null);
  const [msg, setMsg] = useState<{ level: 'error' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    bridge
      .request<HotkeyState>('hotkey.get')
      .then((s) => {
        setRows(s.bindings);
        setResults(s.results);
      })
      .catch((e: unknown) => setMsg({ level: 'error', text: describeError(lang, e) }));
  }, [bridge, lang]);

  // Waiting for a key: the next chord (with Ctrl/Alt/Shift) is taken; Escape cancels.
  useEffect(() => {
    if (capture === null) return undefined;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape') {
        setCapture(null);
        return;
      }
      const c = chordOf(e);
      if (!c) return; // a modifier alone: keep waiting
      setRows((cur) => cur.map((r, i) => (i === capture ? { ...r, ...c } : r)));
      setCapture(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [capture]);

  const scenes = state.scenes?.scenes ?? [];
  const channels = state.audio;
  const [media, setMedia] = useState<SourceSummary[]>([]);
  useEffect(() => {
    bridge
      .request<{ sources: SourceSummary[] }>('source.listAll')
      .then((r) => setMedia(r.sources.filter((s) => s.type === 'ffmpeg_source' || s.type === 'vlc_source' || s.type.startsWith('slideshow'))))
      .catch(() => setMedia([]));
  }, [bridge]);
  const [inputs, setInputs] = useState<SourceSummary[]>([]);
  const [filters, setFilters] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    void (async () => {
      const r = await bridge.request<{ sources: SourceSummary[] }>('source.listAll');
      const list = r.sources.filter((s) => !s.isScene).slice(0, 64);
      setInputs(list);
      // The global channels (microphone, desktop audio) have filters too.
      const globals = state.audio.filter((c) => c.role).map((c) => ({ id: c.id, name: c.name }));
      const all = await Promise.all(
        [...globals, ...list].map(async (s) => {
          const f = await bridge.request<{ filters: { name: string }[] }>('filter.list', { sourceId: s.id }).catch(() => ({ filters: [] }));
          return f.filters.map((x) => ({ id: filterArg(s.id, x.name), name: `${s.name} › ${x.name}` }));
        }),
      );
      setFilters(all.flat());
    })().catch(() => undefined);
  }, [bridge, state.audio]);
  // Items of every scene, for the shortcut of one item.
  const [items, setItems] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    void (async () => {
      const all = await Promise.all(
        (state.scenes?.scenes ?? []).map(async (s) => {
          const r = await bridge.request<{ items: { itemId: number; name: string }[] }>('source.list', { sceneId: s.id }).catch(() => ({ items: [] }));
          return r.items.map((i) => ({ id: itemArg(s.id, i.itemId), name: `${s.name} › ${i.name}` }));
        }),
      );
      setItems(all.flat());
    })().catch(() => undefined);
  }, [bridge, state.scenes?.scenes]);
  // Shortcuts that plugins and scripts registered with the engine.
  const [engine, setEngine] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    bridge
      .request<{ hotkeys: { id: string; name: string; owner: string }[] }>('hotkey.engineList')
      .then((r) => setEngine(r.hotkeys.map((h) => ({ id: h.id, name: h.owner ? `${h.owner} › ${h.name}` : h.name }))))
      .catch(() => setEngine([]));
  }, [bridge]);
  const quick = (state.transition?.quick ?? []).map((q, i) => ({ id: String(i + 1), name: `${i + 1}. ${[...(state.transition?.types ?? []), ...(state.transition?.instances ?? [])].find((x) => x.id === q.type)?.name ?? q.type} ${q.durationMs} ms` }));
  const argOptions = (a: HotkeyAction) =>
    a === 'engine.hotkey'
      ? engine
      : a === 'item.toggle'
      ? items
      : a === 'transition.quick'
        ? quick
        : a.startsWith('source.')
      ? inputs.map((s) => ({ id: s.id, name: s.name }))
      : a === 'filter.toggle'
        ? filters
        : a === 'screenshot.source'
          // Stored by id so that renaming the source keeps the shortcut; an older binding by name stays as it is.
          ? inputs.map((s) => ({ id: rows.some((r) => r.action === a && r.arg === s.name) ? s.name : s.id, name: s.name }))
          : a === 'scene.select'
      ? scenes.map((s) => ({ id: s.id, name: s.name }))
      : a.startsWith('media.')
        ? media.map((s) => ({ id: s.id, name: s.name }))
        : channels.map((c) => ({ id: c.id, name: c.name }));
  const update = (i: number, patch: Partial<HotkeyBinding>) => setRows((cur) => cur.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const dup = firstDuplicate(rows);

  const save = async () => {
    setBusy(true);
    try {
      // What the list shows as selected is what is saved, also when it filled in after the action was chosen.
      const clean = rows.map((r) => ({ ...r, arg: NEEDS_ARG.includes(r.action) ? r.arg || argOptions(r.action)[0]?.id : undefined }));
      const s = await bridge.request<HotkeyState>('hotkey.set', { bindings: clean });
      setRows(s.bindings);
      setResults(s.results);
      onSaved(s);
      const taken = s.results.filter((r) => r.status === 'taken').length;
      setMsg(taken ? { level: 'error', text: t('hotkeys.taken', { n: taken }) } : { level: 'info', text: t('hotkeys.saved') });
    } catch (e) {
      setMsg({ level: 'error', text: describeError(lang, e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      className="ui-dialog--wide"
      title={t('hotkeys.title')}
      actions={
        <>
          <span className="grow small muted cfg-msg" data-level={msg?.level}>
            {msg?.text ?? t('hotkeys.hint')}
          </span>
          <Button variant="primary" disabled={busy || dup >= 0 || capture !== null} onClick={() => void save()}>
            {t('cfg.save')}
          </Button>
          <Button onClick={onClose}>{t('common.close')}</Button>
        </>
      }
    >
      <div className="cfg" data-testid="hotkey-dialog">
        <table className="cfg-table small hotkey-table">
          <thead>
            <tr>
              <th>{t('hotkeys.action')}</th>
              <th>{t('hotkeys.target')}</th>
              <th>{t('hotkeys.key')}</th>
              <th>{t('hotkeys.global')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td>
                  <select
                    value={r.action}
                    aria-label={t('hotkeys.action')}
                    onChange={(e) => {
                      const action = e.target.value as HotkeyAction;
                      update(i, { action, arg: NEEDS_ARG.includes(action) ? (argOptions(action)[0]?.id ?? '') : undefined });
                    }}
                  >
                    {HOTKEY_ACTIONS.map((a) => (
                      <option key={a} value={a}>
                        {t(`hotkeys.a.${a}` as MessageKey)}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  {NEEDS_ARG.includes(r.action) ? (
                    <select value={r.arg ?? ''} aria-label={t('hotkeys.target')} onChange={(e) => update(i, { arg: e.target.value })}>
                      {r.action === 'engine.hotkey' && r.arg && !engine.some((o) => o.id === r.arg) && <option value={r.arg}>{r.arg.split('\u001f').slice(1).join(' › ')}</option>}
                      {argOptions(r.action).map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="muted">-</span>
                  )}
                </td>
                <td>
                  <Button small onClick={() => setCapture(capture === i ? null : i)} aria-pressed={capture === i}>
                    {capture === i ? t('hotkeys.press') : r.code ? formatChord(r) : t('hotkeys.setKey')}
                  </Button>{' '}
                  {r.code && !r.action.startsWith('audio.pushTo') && needsModifier(r) && <Badge tone="warn">{t('hotkeys.needsModifier')}</Badge>}
                  {i === dup && <Badge tone="danger">{t('hotkeys.duplicate')}</Badge>}
                  {results[i]?.status === 'taken' && <Badge tone="danger">{t('hotkeys.takenOne')}</Badge>}
                </td>
                <td>
                  <input type="checkbox" checked={r.global} aria-label={t('hotkeys.global')} onChange={(e) => update(i, { global: e.target.checked })} />
                </td>
                <td>
                  <Button small variant="danger" aria-label={t('hotkeys.remove')} title={t('hotkeys.remove')} onClick={() => setRows((cur) => cur.filter((_, j) => j !== i))}>
                    ✕
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="cfg-actions">
          <Button small disabled={rows.length >= 64} onClick={() => setRows((cur) => [...cur, { action: 'record.start', code: '', ctrl: false, alt: false, shift: false, global: false }])}>
            {t('hotkeys.add')}
          </Button>
        </div>
        <p className="small muted">{t('hotkeys.rules')}</p>
        <p className="small muted">{t('hotkeys.globalHint')}</p>
      </div>
    </Dialog>
  );
}
