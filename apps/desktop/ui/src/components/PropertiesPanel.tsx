import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useOcclusion } from '../app/occlusion';
import { useLang, useT } from '../i18n';
import { BridgeError } from '../protocol/bridge';
import type { FontValue, SourceProperties, SourceProperty } from '../protocol/types';
import { Button } from './ui/Button';

/**
 * Generic source properties editor (Phase 5.2). The form is built from the
 * host's description of the source's libobs properties (source.getProperties):
 * no source has a hand-written screen. Changes are sent after a short pause
 * (the preview shows them live); the host validates every value and answers
 * with the properties read back from libobs (visibility may change, e.g.
 * browser "local file"). Cancel restores the values from when it opened.
 *
 * It floats over the window without hiding the native preview: its rectangle
 * is cut out of the preview (occlusion, docs/25).
 */
const SEND_DELAY_MS = 300;
const FONT_FACES = ['Malgun Gothic', 'Segoe UI', 'Arial', 'Consolas', 'Gulim', 'Batang', 'Noto Sans KR', 'Tahoma'];

type Values = Record<string, unknown>;

function flatten(props: SourceProperty[], out: Values = {}): Values {
  for (const p of props) {
    if ('value' in p && p.value !== undefined) out[p.name] = p.value;
    if (p.type === 'group') flatten(p.children, out);
  }
  return out;
}

/** libobs colors are 0xAABBGGRR. */
export function colorToHex(v: number): string {
  const r = v & 0xff;
  const g = (v >>> 8) & 0xff;
  const b = (v >>> 16) & 0xff;
  return `#${[r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}
export function hexToColor(hex: string, alpha: number): number {
  const n = Number.parseInt(hex.slice(1), 16);
  const r = (n >>> 16) & 0xff;
  const g = (n >>> 8) & 0xff;
  const b = n & 0xff;
  return ((alpha & 0xff) * 0x1000000 + (b << 16) + (g << 8) + r) >>> 0;
}

export function PropertiesPanel({
  sourceId,
  created,
  filter,
  embedded = false,
  transition = false,
  script,
  onClose,
}: {
  sourceId: string;
  created?: { sceneId: string; itemId: number };
  /** Phase 5.4: edit this filter of the source instead of the source. */
  filter?: string;
  /** Inside another floating panel (the filter panel): form only, no title, buttons or occlusion of its own. */
  embedded?: boolean;
  /** WP2: edit the current scene transition instead of a source (sourceId is unused). */
  transition?: boolean;
  /** WP2: edit the settings of this Lua script instead of a source (sourceId is unused). */
  script?: string;
  onClose: () => void;
}) {
  const { bridge, dispatch, run } = useApp();
  const t = useT();
  const lang = useLang();
  const ref = useRef<HTMLDivElement>(null);
  useOcclusion(ref, !embedded);
  const target = useMemo(() => (filter ? { filter } : {}), [filter]);
  const [desc, setDesc] = useState<SourceProperties | null>(null);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<Values>({});
  const original = useRef<Values | null>(null);
  const changed = useRef(new Set<string>());
  const pending = useRef<Values>({});
  const timer = useRef<number | undefined>(undefined);
  const inflight = useRef<Promise<unknown>>(Promise.resolve());

  const read = useCallback(
    () =>
      script
        ? bridge.request<SourceProperties>('script.getProperties', { id: script })
        : transition
        ? bridge.request<SourceProperties>('transition.getProperties')
        : bridge.request<SourceProperties>('source.getProperties', { sourceId, ...target }),
    [bridge, script, transition, sourceId, target],
  );
  const write = useCallback(
    (settings: Values) =>
      script
        ? bridge.request<SourceProperties>('script.setProperties', { id: script, settings })
        : transition
        ? bridge.request<SourceProperties>('transition.setProperties', { settings })
        : bridge.request<SourceProperties>('source.setProperties', { sourceId, ...target, settings }),
    [bridge, script, transition, sourceId, target],
  );

  const load = useCallback(
    (r: SourceProperties) => {
      setDesc(r);
      if (!original.current) original.current = flatten(r.properties);
    },
    [setDesc],
  );

  useEffect(() => {
    read()
      .then(load)
      .catch((e: unknown) => {
        if (e instanceof BridgeError && e.code === 'not_found') setGone(true);
        else setError(describeError(lang, e));
      });
  }, [read, load, lang]);

  const send = useCallback(() => {
    window.clearTimeout(timer.current);
    const batch = pending.current;
    pending.current = {};
    if (Object.keys(batch).length === 0) return inflight.current;
    inflight.current = inflight.current
      .then(() => write(batch))
      .then((r) => {
        setError('');
        load(r);
      })
      .catch((e: unknown) => {
        setError(describeError(lang, e));
        // The host applied nothing from this batch: show its values again.
        setDraft((d) => {
          const next = { ...d };
          for (const k of Object.keys(batch)) delete next[k];
          return next;
        });
        return read().then(load, () => undefined);
      });
    return inflight.current;
  }, [read, write, load, lang]);

  // Closing (or switching filters) sends what is still waiting for the pause.
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      if (Object.keys(pending.current).length > 0) void send();
    },
    [send],
  );

  const change = (name: string, value: unknown, now = false) => {
    changed.current.add(name);
    setDraft((d) => ({ ...d, [name]: value }));
    pending.current = { ...pending.current, [name]: value };
    window.clearTimeout(timer.current);
    if (now) void send();
    else timer.current = window.setTimeout(() => void send(), SEND_DELAY_MS);
  };

  const ok = () => {
    void send().then(onClose);
  };
  const cancel = () => {
    window.clearTimeout(timer.current);
    pending.current = {};
    if (created) {
      // Cancel of "add source": remove what was just added.
      void inflight.current.then(() => run('source.remove', { sceneId: created.sceneId, itemId: created.itemId })).then(onClose);
      return;
    }
    const orig = original.current ?? {};
    const keys = [...changed.current].filter((k) => k in orig);
    if (keys.length === 0) {
      onClose();
      return;
    }
    const all = Object.fromEntries(keys.map((k) => [k, orig[k]]));
    void inflight.current
      .then(() => write(all))
      .catch(() =>
        // A restored value may be hidden by another restored value (e.g. URL vs local
        // file): restore one by one, ignoring the ones the source no longer shows.
        keys.reduce<Promise<unknown>>(
          (p, k) => p.then(() => write({ [k]: orig[k] }).catch(() => undefined)),
          Promise.resolve(),
        ),
      )
      .catch((e: unknown) => dispatch({ type: 'notice', level: 'error', text: describeError(lang, e), at: Date.now() }))
      .finally(onClose);
  };

  const value = (p: SourceProperty): unknown => (p.name in draft ? draft[p.name] : 'value' in p ? p.value : undefined);

  const field = (p: SourceProperty, disabled: boolean): ReactNode => {
    const off = disabled || !p.enabled;
    const label = (
      <span className="prop__label small" title={p.longDescription}>
        {p.label || p.name}
      </span>
    );
    switch (p.type) {
      case 'bool':
        return (
          <label className="prop prop--inline" key={p.name}>
            <input type="checkbox" checked={Boolean(value(p))} disabled={off} onChange={(e) => change(p.name, e.target.checked, true)} />
            {label}
          </label>
        );
      case 'int':
      case 'float': {
        const v = Number(value(p));
        const set = (raw: string) => {
          const n = p.type === 'int' ? Math.round(Number(raw)) : Number(raw);
          if (Number.isFinite(n) && n >= p.min && n <= p.max) change(p.name, n);
          else setDraft((d) => ({ ...d, [p.name]: raw })); // shown, not sent
        };
        return (
          <label className="prop" key={p.name}>
            {label}
            <span className="prop__row">
              {p.slider && (
                <input type="range" min={p.min} max={p.max} step={p.step || 1} value={Number.isFinite(v) ? v : p.min} disabled={off} onChange={(e) => set(e.target.value)} />
              )}
              <input
                type="number"
                className="ui-input prop__number"
                min={p.min}
                max={p.max}
                step={p.step || (p.type === 'int' ? 1 : 0.01)}
                value={String(value(p) ?? '')}
                disabled={off}
                onChange={(e) => set(e.target.value)}
              />
              {p.suffix && <span className="small muted">{p.suffix}</span>}
            </span>
          </label>
        );
      }
      case 'text':
        if (p.textType === 'info')
          return (
            <p key={p.name} className={`prop__info small ${p.infoType === 'warning' ? 'warning' : p.infoType === 'error' ? 'output__error' : 'muted'}`}>
              {p.label}
            </p>
          );
        return (
          <label className="prop" key={p.name}>
            {label}
            {p.textType === 'multiline' ? (
              <textarea
                className={`ui-input prop__textarea${p.monospace ? ' mono' : ''}`}
                rows={5}
                value={String(value(p) ?? '')}
                disabled={off}
                onChange={(e) => change(p.name, e.target.value)}
              />
            ) : (
              <input
                className="ui-input"
                type={p.textType === 'password' ? 'password' : 'text'}
                placeholder={p.textType === 'password' && p.hasValue ? t('props.passwordKeep') : undefined}
                value={String(value(p) ?? '')}
                disabled={off}
                onChange={(e) => change(p.name, e.target.value)}
              />
            )}
          </label>
        );
      case 'path':
        return (
          <label className="prop" key={p.name}>
            {label}
            <span className="prop__row">
              <input className="ui-input grow" value={String(value(p) ?? '')} disabled={off} onChange={(e) => change(p.name, e.target.value)} />
              <Button
                small
                disabled={off}
                onClick={() => {
                  const current = String(value(p) ?? '');
                  bridge
                    .request<{ path: string }>('dialog.openFile', { mode: p.pathType, ...(p.filter ? { filter: p.filter } : {}), ...(current || p.defaultPath ? { defaultPath: current || p.defaultPath } : {}) }, 600000)
                    .then((r) => change(p.name, r.path, true))
                    .catch((e: unknown) => {
                      if (!(e instanceof BridgeError && e.message.startsWith('cancelled|'))) setError(describeError(lang, e));
                    });
                }}
              >
                {t('props.browse')}
              </Button>
            </span>
          </label>
        );
      case 'list': {
        const v = value(p);
        const index = p.items.findIndex((it) => it.value === v);
        if (p.comboType === 'editable')
          return (
            <label className="prop" key={p.name}>
              {label}
              <input className="ui-input" list={`dl-${p.name}`} value={String(v ?? '')} disabled={off} onChange={(e) => change(p.name, p.format === 'string' ? e.target.value : Number(e.target.value))} />
              <datalist id={`dl-${p.name}`}>
                {p.items.map((it) => (
                  <option key={String(it.value)} value={String(it.value)}>
                    {it.label}
                  </option>
                ))}
              </datalist>
            </label>
          );
        return (
          <label className="prop" key={p.name}>
            {label}
            <select className="ui-input" value={index < 0 ? '' : String(index)} disabled={off} onChange={(e) => change(p.name, p.items[Number(e.target.value)].value, true)}>
              {index < 0 && <option value="">{String(v ?? '')}</option>}
              {p.items.map((it, i) => (
                <option key={i} value={String(i)} disabled={it.disabled}>
                  {it.label}
                </option>
              ))}
            </select>
          </label>
        );
      }
      case 'color':
      case 'colorAlpha': {
        const v = Number(value(p)) >>> 0;
        const alpha = p.type === 'color' ? 255 : v >>> 24;
        return (
          <label className="prop" key={p.name}>
            {label}
            <span className="prop__row">
              <input type="color" value={colorToHex(v)} disabled={off} onChange={(e) => change(p.name, hexToColor(e.target.value, alpha))} />
              <span className="mono small">{colorToHex(v)}</span>
              {p.type === 'colorAlpha' && (
                <>
                  <span className="small muted">{t('props.alpha')}</span>
                  <input type="range" min={0} max={255} value={alpha} disabled={off} onChange={(e) => change(p.name, hexToColor(colorToHex(v), Number(e.target.value)))} />
                </>
              )}
            </span>
          </label>
        );
      }
      case 'font': {
        const f = (value(p) as FontValue | undefined) ?? { face: '', size: 32, style: '', flags: 0 };
        const set = (patch: Partial<FontValue>) => change(p.name, { ...f, ...patch });
        const flag = (bit: number, key: Parameters<typeof t>[0]) => (
          <label className="prop--inline small">
            <input type="checkbox" checked={(f.flags & bit) !== 0} disabled={off} onChange={(e) => set({ flags: e.target.checked ? f.flags | bit : f.flags & ~bit })} />
            {t(key)}
          </label>
        );
        return (
          <fieldset className="prop prop__group" key={p.name}>
            <legend className="small">{p.label}</legend>
            <span className="prop__row">
              <input className="ui-input grow" list="font-faces" aria-label={t('props.fontFace')} value={f.face} disabled={off} onChange={(e) => e.target.value && set({ face: e.target.value })} />
              <input
                className="ui-input prop__number"
                type="number"
                min={1}
                max={1024}
                aria-label={t('props.fontSize')}
                value={f.size}
                disabled={off}
                onChange={(e) => {
                  const n = Math.round(Number(e.target.value));
                  if (n >= 1 && n <= 1024) set({ size: n });
                }}
              />
            </span>
            <span className="prop__row">
              {flag(1, 'props.bold')}
              {flag(2, 'props.italic')}
              {flag(4, 'props.underline')}
              {flag(8, 'props.strike')}
            </span>
            <datalist id="font-faces">
              {FONT_FACES.map((x) => (
                <option key={x} value={x} />
              ))}
            </datalist>
          </fieldset>
        );
      }
      case 'button':
        return (
          <div className="prop" key={p.name}>
            <Button
              small
              disabled={off || !p.allowed}
              title={p.allowed ? p.longDescription : t('props.buttonBlocked')}
              onClick={() =>
                void inflight.current
                  .then(() => (script ? bridge.request<SourceProperties>('script.pressButton', { id: script, name: p.name }) : bridge.request<SourceProperties>('source.pressButton', { sourceId, ...target, name: p.name })))
                  .then(load)
                  .catch((e: unknown) => setError(describeError(lang, e)))
              }
            >
              {p.label}
            </Button>
          </div>
        );
      case 'group': {
        const checked = p.checkable ? Boolean(value(p)) : true;
        return (
          <fieldset className="prop prop__group" key={p.name}>
            <legend className="small">
              {p.checkable ? (
                <label className="prop--inline">
                  <input type="checkbox" checked={checked} disabled={off} onChange={(e) => change(p.name, e.target.checked, true)} />
                  {p.label}
                </label>
              ) : (
                p.label
              )}
            </legend>
            {p.children.map((c) => field(c, off || !checked))}
          </fieldset>
        );
      }
      case 'editableList': {
        const items = (value(p) as { value: string }[] | undefined) ?? [];
        const set = (next: { value: string }[]) => change(p.name, next, true);
        const move = (i: number, d: number) => {
          const next = [...items];
          [next[i], next[i + d]] = [next[i + d], next[i]];
          set(next);
        };
        return (
          <fieldset className="prop prop__group" key={p.name} data-testid={`prop-list-${p.name}`}>
            <legend className="small">{p.label || p.name}</legend>
            {items.map((it, i) => (
              <span className="prop__row" key={`${i}:${it.value}`}>
                <span className="small grow prop__list-item" title={it.value}>
                  {it.value.split(/[\\/]/).pop()}
                </span>
                <Button small disabled={off || i === 0} aria-label={t('props.moveUp')} onClick={() => move(i, -1)}>
                  ↑
                </Button>
                <Button small disabled={off || i === items.length - 1} aria-label={t('props.moveDown')} onClick={() => move(i, 1)}>
                  ↓
                </Button>
                <Button small disabled={off} onClick={() => set(items.filter((_, k) => k !== i))}>
                  {t('props.remove')}
                </Button>
              </span>
            ))}
            {p.listType !== 'strings' && (
              <Button
                small
                disabled={off}
                onClick={() =>
                  void bridge
                    .request<{ path: string }>('dialog.openFile', { mode: 'open', ...(p.filter ? { filter: p.filter } : {}), ...(p.defaultPath ? { defaultPath: p.defaultPath } : {}) }, 600000)
                    .then((r) => set([...items, { value: r.path }]))
                    .catch((e: unknown) => {
                      if (!(e instanceof BridgeError && e.message.startsWith('cancelled|'))) setError(describeError(lang, e));
                    })
                }
              >
                {t('props.addFile')}
              </Button>
            )}
            {p.listType !== 'files' && (
              <input
                className="ui-input"
                placeholder={t('props.addText')}
                disabled={off}
                onKeyDown={(e) => {
                  const text = e.currentTarget.value.trim();
                  if (e.key !== 'Enter' || !text) return;
                  set([...items, { value: text }]);
                  e.currentTarget.value = '';
                }}
              />
            )}
          </fieldset>
        );
      }
      case 'unsupported':
        return (
          <div className="prop" key={p.name}>
            {label}
            <span className="small muted">{t('props.unsupported', { d: p.kind })}</span>
          </div>
        );
    }
  };

  const body = gone ? (
    <p className="small muted">{t('props.gone')}</p>
  ) : !desc ? (
    <p className="small muted">{t('props.loading')}</p>
  ) : desc.properties.length === 0 ? (
    <p className="small muted">{t('props.none')}</p>
  ) : (
    desc.properties.map((p) => field(p, false))
  );
  if (embedded)
    // Filter settings inside the filter panel: changes apply live (no OK/cancel).
    return (
      <div className="props-embedded" data-testid="filter-properties">
        {body}
        {error && <p className="small output__error">{error}</p>}
      </div>
    );

  return (
    <div className="props-panel" ref={ref} role="dialog" aria-label={t('props.title', { name: desc?.name ?? '' })} data-testid="properties-panel">
      <div className="props-panel__title">{t('props.title', { name: desc?.name ?? '…' })}</div>
      <div className="props-panel__body">
        {desc?.type === 'browser_source' && <p className="small muted">{t('p16.props.urlSecret')}</p>}
        {gone ? (
          <p className="small muted">{t('props.gone')}</p>
        ) : !desc ? (
          <p className="small muted">{t('props.loading')}</p>
        ) : desc.properties.length === 0 ? (
          <p className="small muted">{t('props.none')}</p>
        ) : (
          desc.properties.map((p) => field(p, false))
        )}
        {desc?.type === 'browser_source' && desc.properties.some((p) => p.name === 'webpage_control_level' && Number(value(p)) >= 4) && (
          <p className="small output__error" data-testid="browser-control-warning">
            {t('props.browserControl')}
          </p>
        )}
      </div>
      {error && <p className="props-panel__error small output__error">{error}</p>}
      <div className="props-panel__actions">
        <span className="small muted grow">{t('props.liveHint')}</span>
        <Button onClick={cancel}>{created ? t('props.cancelAdd') : t('props.cancel')}</Button>
        <Button variant="primary" onClick={gone ? onClose : ok}>
          {t('props.ok')}
        </Button>
      </div>
    </div>
  );
}
