import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { chordOf, firstDuplicate, formatChord, needsModifier } from '../app/hotkeys';
import { useLang, useT, type MessageKey } from '../i18n';
import { HOTKEY_ACTIONS, type HotkeyAction, type HotkeyBinding, type HotkeyState, type SourceSummary } from '../protocol/types';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

const NEEDS_ARG: readonly HotkeyAction[] = ['scene.select', 'audio.toggleMute', 'media.playPause', 'media.restart'];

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
      .then((r) => setMedia(r.sources.filter((s) => s.type === 'ffmpeg_source' || s.type.startsWith('slideshow'))))
      .catch(() => setMedia([]));
  }, [bridge]);
  const argOptions = (a: HotkeyAction) =>
    a === 'scene.select'
      ? scenes.map((s) => ({ id: s.id, name: s.name }))
      : a.startsWith('media.')
        ? media.map((s) => ({ id: s.id, name: s.name }))
        : channels.map((c) => ({ id: c.id, name: c.name }));
  const update = (i: number, patch: Partial<HotkeyBinding>) => setRows((cur) => cur.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const dup = firstDuplicate(rows);

  const save = async () => {
    setBusy(true);
    try {
      const clean = rows.map((r) => ({ ...r, arg: NEEDS_ARG.includes(r.action) ? r.arg : undefined }));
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
                  {r.code && needsModifier(r) && <Badge tone="warn">{t('hotkeys.needsModifier')}</Badge>}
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
