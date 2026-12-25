import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT } from '../i18n';
import type { Command } from '../protocol/types';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

interface Option {
  key: string;
  value: string;
}
interface Settings {
  target: 'file' | 'network';
  folder: string;
  name: string;
  url: string;
  format: string;
  videoEncoder: string;
  audioEncoder: string;
  videoBitrate: number;
  audioBitrate: number;
  gop: number;
  width: number;
  height: number;
  track: number;
  videoOptions?: Option[];
  audioOptions?: Option[];
  muxerOptions?: Option[];
}
interface CustomState {
  settings: Settings;
  formats: { name: string }[];
  hasKey: boolean;
  state: 'idle' | 'starting' | 'running' | 'stopping' | 'failed';
  error: string;
  address: string;
  bytes: number;
  seconds: number;
}

const LISTS = ['muxerOptions', 'videoOptions', 'audioOptions'] as const;
type ListName = (typeof LISTS)[number];
type Draft = Omit<Settings, ListName> & Record<ListName, string>;

// One "name=value" per line; the host checks every entry.
const toText = (list?: Option[]) => (list ?? []).map((o) => `${o.key}=${o.value}`).join('\n');
const toList = (text: string): Option[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const eq = line.indexOf('=');
      return eq < 0 ? { key: line, value: '' } : { key: line.slice(0, eq).trim(), value: line.slice(eq + 1) };
    });

const draftOf = (s: Settings): Draft => ({ ...s, muxerOptions: toText(s.muxerOptions), videoOptions: toText(s.videoOptions), audioOptions: toText(s.audioOptions) });

/** Custom FFmpeg output: format, codecs and options of the user's own, to a file or an address. */
export function CustomOutputDialog({ onClose }: { onClose: () => void }) {
  const { bridge } = useApp();
  const t = useT();
  const lang = useLang();
  const [info, setInfo] = useState<CustomState | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [key, setKey] = useState('');
  const [error, setError] = useState('');
  const running = !!info && info.state !== 'idle' && info.state !== 'failed';

  const call = async (cmd: Command, params: Record<string, unknown> = {}) => {
    const r = await bridge.request<CustomState>(cmd, params);
    setInfo(r);
    return r;
  };
  const run = (work: () => Promise<unknown>) => {
    setError('');
    void work().catch((e: unknown) => setError(describeError(lang, e)));
  };
  const save = (d: Draft) =>
    call('custom.save', { settings: { ...d, muxerOptions: toList(d.muxerOptions), videoOptions: toList(d.videoOptions), audioOptions: toList(d.audioOptions) } });

  useEffect(() => {
    let alive = true;
    const poll = () =>
      void bridge
        .request<CustomState>('custom.get')
        .then((r) => {
          if (!alive) return;
          setInfo(r);
          setDraft((d) => d ?? draftOf(r.settings));
        })
        .catch(() => undefined);
    poll();
    const timer = window.setInterval(poll, 1000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [bridge]);

  const set = <K extends keyof Draft>(name: K, value: Draft[K]) => setDraft((d) => (d ? { ...d, [name]: value } : d));
  const text = (name: 'name' | 'folder' | 'url' | 'videoEncoder' | 'audioEncoder', placeholder = '') => (
    <label className="cfg-field">
      <span className="cfg-field__label small muted">{t(`custom.${name}`)}</span>
      <input data-testid={`custom-${name}`} value={draft?.[name] ?? ''} placeholder={placeholder} spellCheck={false} disabled={running} onChange={(e) => set(name, e.target.value)} />
    </label>
  );
  const number = (name: 'videoBitrate' | 'audioBitrate' | 'gop' | 'width' | 'height' | 'track') => (
    <label className="cfg-field">
      <span className="cfg-field__label small muted">{t(`custom.${name}`)}</span>
      <input type="number" data-testid={`custom-${name}`} value={draft?.[name] ?? 0} min={0} disabled={running} onChange={(e) => set(name, Number(e.target.value))} />
    </label>
  );

  return (
    <Dialog
      title={t('menu.customOutput')}
      actions={
        <>
          <Button disabled={!draft || running} data-testid="custom-save" onClick={() => draft && run(() => save(draft))}>
            {t('custom.save')}
          </Button>
          {running ? (
            <Button variant="primary" data-testid="custom-stop" onClick={() => run(() => call('custom.stop'))}>
              {t('custom.stop')}
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={!draft}
              data-testid="custom-start"
              onClick={() => draft && run(() => save(draft).then(() => call('custom.start')))}
            >
              {t('custom.start')}
            </Button>
          )}
          <Button onClick={onClose}>{t('common.close')}</Button>
        </>
      }
    >
      <div className="cfg" data-testid="custom-dialog">
        <p className="small muted">{t('custom.hint')}</p>
        {draft && info && (
          <>
            <label className="cfg-field">
              <span className="cfg-field__label small muted">{t('custom.target')}</span>
              <select data-testid="custom-target" value={draft.target} disabled={running} onChange={(e) => set('target', e.target.value as Draft['target'])}>
                <option value="file">{t('custom.file')}</option>
                <option value="network">{t('custom.network')}</option>
              </select>
            </label>
            {draft.target === 'file' ? (
              <>
                {text('folder', t('custom.defaultFolder'))}
                {text('name')}
              </>
            ) : (
              text('url', 'srt://127.0.0.1:9000?passphrase={key}')
            )}
            <label className="cfg-field">
              <span className="cfg-field__label small muted">{t('custom.format')}</span>
              <select data-testid="custom-format" value={draft.format} disabled={running} onChange={(e) => set('format', e.target.value)}>
                {info.formats.map((f) => (
                  <option key={f.name} value={f.name}>
                    {f.name}
                  </option>
                ))}
              </select>
            </label>
            {text('videoEncoder', 'libx264')}
            {number('videoBitrate')}
            {number('gop')}
            {number('width')}
            {number('height')}
            {text('audioEncoder', 'aac')}
            {number('audioBitrate')}
            {number('track')}
            {LISTS.map((list) => (
              <label key={list} className="cfg-field">
                <span className="cfg-field__label small muted">{t(`custom.${list}`)}</span>
                <textarea data-testid={`custom-${list}`} rows={2} value={draft[list]} spellCheck={false} disabled={running} onChange={(e) => set(list, e.target.value)} />
              </label>
            ))}
            <label className="cfg-field">
              <span className="cfg-field__label small muted">{t(info.hasKey ? 'custom.keySaved' : 'custom.key')}</span>
              <input type="password" autoComplete="off" data-testid="custom-key" value={key} disabled={running} onChange={(e) => setKey(e.target.value)} />
            </label>
            <div>
              <Button disabled={running || !key} data-testid="custom-key-save" onClick={() => run(() => call('custom.setKey', { value: key }).then(() => setKey('')))}>
                {t('custom.keyStore')}
              </Button>{' '}
              <Button disabled={running || !info.hasKey} onClick={() => run(() => call('custom.setKey', { value: '' }))}>
                {t('custom.keyRemove')}
              </Button>
            </div>
            <p className="small" data-testid="custom-status">
              {t(`custom.state.${info.state}`)}
              {running ? ` · ${Math.floor(info.seconds)}s · ${(info.bytes / 1024 / 1024).toFixed(1)} MB` : ''}
              {info.address ? ` · ${info.address}` : ''}
            </p>
            {info.state === 'failed' && info.error && (
              <p className="small output__error" role="alert">
                {info.error}
              </p>
            )}
          </>
        )}
        {error && (
          <p className="small output__error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
