import { useRef, useState } from 'react';
import { channelPref, setChannelPref, showAllChannels, useMixerPrefs } from '../state/mixerPrefs';
import { useApp } from '../app/context';
import { formatDb } from '../app/format';
import { useT, type MessageKey } from '../i18n';
import type { AudioChannel } from '../protocol/types';
import { useLevel } from '../state/levels';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { ContextMenu, type MenuItem } from './ui/Menu';
import { Meter } from './ui/Meter';
import { Panel } from './ui/Panel';

const SLIDER_MIN_DB = -60; // the bottom of the slider means silence (-inf)

/** Name shown for a channel: the global channels use the UI's own words. */
export function channelLabel(t: (k: MessageKey) => string, ch: Pick<AudioChannel, 'role' | 'name'>): string {
  return ch.role ? t(`audio.role.${ch.role}` as MessageKey) : ch.name;
}

function Channel({ ch, onMenu }: { ch: AudioChannel; onMenu: (ch: AudioChannel, x: number, y: number) => void }) {
  const { actions } = useApp();
  const t = useT();
  const level = useLevel(ch.id);
  // While dragging, show the local value; otherwise always the engine value.
  const [draft, setDraft] = useState<number | null>(null);
  const sending = useRef(false);
  const queued = useRef<number | null>(null);

  const send = (db: number) => {
    // One request in flight at a time; the latest value wins (no flood, no
    // await inside a loop).
    if (sending.current) {
      queued.current = db;
      return;
    }
    sending.current = true;
    const target = db <= SLIDER_MIN_DB ? -96 : db;
    void actions.audioSetVolume(ch.id, target).finally(() => {
      sending.current = false;
      const next = queued.current;
      queued.current = null;
      if (next !== null) send(next);
    });
  };

  const engineDb = Math.max(SLIDER_MIN_DB, ch.volumeDb);
  const value = draft ?? engineDb;
  const own = channelPref(useMixerPrefs(), ch.id).name;
  const name = own || channelLabel(t, ch);
  return (
    <div className={`mixer__channel${ch.muted ? ' mixer__channel--muted' : ''}`} data-channel={ch.id}>
      <div className="mixer__head">
        <span className="mixer__name" title={ch.device?.name || ch.name}>
          {name}
        </span>
        {ch.device?.status === 'not_found' && (
          <Badge tone="danger" title={t('audio.deviceMissingHint')}>
            {t('audio.deviceMissing')}
          </Badge>
        )}
        {!ch.active && !ch.role && <Badge>{t('audio.inactive')}</Badge>}
        {ch.monitoring && <Badge tone="info">{t('audio.monitoringOn')}</Badge>}
        {ch.filters > 0 && <Badge>{t('audio.filterCount', { n: ch.filters })}</Badge>}
      </div>
      <div className="mixer__meters">
        <Meter magnitudeDb={level.magnitudeL} peakDb={level.peakL} label={`${name} L`} />
        <Meter magnitudeDb={level.magnitudeR} peakDb={level.peakR} label={`${name} R`} />
      </div>
      <input
        className="ui-slider mixer__slider"
        type="range"
        min={SLIDER_MIN_DB}
        max={0}
        step={0.5}
        value={value}
        aria-label={`${name} ${t('audio.volume')}`}
        onChange={(e) => {
          const db = Number(e.target.value);
          setDraft(db);
          send(db);
        }}
        onPointerUp={() => setDraft(null)}
        onBlur={() => setDraft(null)}
      />
      <span className="small mono muted mixer__db">{formatDb(ch.volumeDb)}</span>
      <IconButton
        icon={ch.muted ? 'speaker-off' : 'speaker'}
        label={ch.muted ? t('audio.unmute') : t('audio.mute')}
        small
        variant={ch.muted ? 'danger' : 'ghost'}
        active={ch.muted}
        onClick={() => void actions.audioSetMuted(ch.id, !ch.muted)}
      />
      <IconButton
        icon="more"
        label={t('audio.menu', { name })}
        small
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          onMenu(ch, r.left, r.bottom);
        }}
      />
    </div>
  );
}

export function AudioMixer() {
  const { state, actions, openConfig, openAudioAdvanced, openFilters, editSource } = useApp();
  const t = useT();
  const [menu, setMenu] = useState<{ ch: AudioChannel; x: number; y: number } | null>(null);
  const info = state.audioInfo;
  const { bridge } = useApp();
  const prefs = useMixerPrefs(bridge);
  const shown = state.audio.filter((ch) => !channelPref(prefs, ch.id).hidden);
  const hidden = state.audio.length - shown.length;
  const rename = (ch: AudioChannel) => {
    const name = window.prompt(t('audio.renamePrompt'), channelPref(prefs, ch.id).name || channelLabel(t, ch));
    if (name !== null) setChannelPref(bridge, ch.id, { name: name.trim().slice(0, 128) });
  };
  const audioPresetId = state.config?.items.profile.find((p) => p.id === state.config?.activeProfileId) as
    | { audioPresetId?: string }
    | undefined;
  const deviceName = (slot: 'desktop' | 'mic') => {
    const id = info?.global[slot] ?? 'disabled';
    if (id === 'disabled') return t('audio.deviceOff');
    if (id === 'default') return t('audio.deviceDefault');
    const list = slot === 'desktop' ? info?.devices.outputs : info?.devices.inputs;
    return list?.find((d) => d.id === id)?.name ?? t('audio.deviceMissing');
  };
  const items = (ch: AudioChannel): MenuItem[] => [
    { label: t('audio.advanced'), onSelect: () => openAudioAdvanced(ch.id) },
    { label: t('audio.filters'), onSelect: () => openFilters(ch.id) },
    { label: t('audio.rename'), onSelect: () => rename(ch) },
    { label: t('audio.hide'), onSelect: () => setChannelPref(bridge, ch.id, { hidden: true }) },
    {
      label: ch.monitoring ? t('audio.monitorOff') : t('audio.monitorOn'),
      onSelect: () => void actions.audioSetMonitoring(ch.id, !ch.monitoring),
    },
    ...(ch.role
      ? [{ label: t('audio.deviceSettings'), onSelect: () => openConfig('audioPreset', audioPresetId?.audioPresetId), separator: true }]
      : [{ label: t('audio.properties'), onSelect: () => editSource(ch.id), separator: true }]),
  ];
  return (
    <Panel
      title={t('audio.title')}
      className="area-mixer"
      actions={
        <Button small onClick={() => openAudioAdvanced()} title={t('audio.advancedHint')}>
          {t('audio.advancedShort')}
        </Button>
      }
    >
      <div className={`mixer${prefs.vertical ? ' mixer--vertical' : ''}`}>
        {shown.map((ch) => (
          <Channel key={ch.id} ch={ch} onMenu={(c, x, y) => setMenu({ ch: c, x, y })} />
        ))}
        {state.audio.length === 0 && <p className="small muted">{t('audio.empty')}</p>}
      </div>
      {hidden > 0 && (
        <button type="button" className="link-button small" data-testid="mixer-show-all" onClick={() => showAllChannels(bridge)}>
          {t('audio.showHidden', { n: hidden })}
        </button>
      )}
      <div className="small muted mixer__devices">
        <span>
          {t('audio.role.desktop')}: {deviceName('desktop')} · {t('audio.role.mic')}: {deviceName('mic')}
        </span>{' '}
        <button type="button" className="link-button" onClick={() => openConfig('audioPreset', audioPresetId?.audioPresetId)}>
          {t('audio.deviceSettings')}
        </button>
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items(menu.ch)} onClose={() => setMenu(null)} />}
    </Panel>
  );
}
