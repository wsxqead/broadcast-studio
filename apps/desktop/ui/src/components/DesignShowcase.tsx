import { useState } from 'react';
import { BrandLockup, BrandMark } from '../brand/BrandMark';
import { Badge, type BadgeTone } from './ui/Badge';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Checkbox, Field, Select, Switch, TextInput } from './ui/Field';
import { Icon, type IconName } from './ui/Icon';
import { IconButton } from './ui/IconButton';
import { ListRow } from './ui/ListRow';
import { ContextMenu } from './ui/Menu';
import { Meter } from './ui/Meter';
import { Notice } from './ui/Notice';
import { Popover } from './ui/Popover';
import { Tabs } from './ui/Tabs';

const ICONS: IconName[] = ['play', 'stop', 'record', 'plus', 'minus', 'close', 'check', 'chevron-down', 'eye', 'eye-off', 'lock', 'unlock', 'trash', 'settings', 'more', 'warning', 'error', 'info', 'live', 'refresh', 'folder', 'mic', 'speaker', 'speaker-off', 'edit', 'copy', 'drag', 'search', 'scene', 'source', 'link'];
const TONES: BadgeTone[] = ['neutral', 'live', 'warn', 'ok', 'info', 'danger'];

/** Test bundle only (?designTest=1): every design-system component in one dialog, to check both themes by eye. */
export function DesignShowcase() {
  const [tab, setTab] = useState('a');
  const [on, setOn] = useState(true);
  const [pop, setPop] = useState<HTMLElement | null>(null);
  return (
    <Dialog title="Design system (Onframe)" className="ui-dialog--wide" actions={null}>
      <div className="showcase" data-testid="design-showcase">
        <section>
          <h4>Brand</h4>
          <div className="showcase__row">
            <BrandMark size={40} />
            <BrandLockup size={24} />
            <span className="muted small">Onframe · 온프레임</span>
          </div>
        </section>
        <section>
          <h4>Buttons</h4>
          <div className="showcase__row">
            <Button>Default</Button>
            <Button variant="primary" icon="play">Primary</Button>
            <Button variant="danger" icon="stop">Danger</Button>
            <Button variant="ghost">Ghost</Button>
            <Button disabled>Disabled</Button>
            <Button small>Small</Button>
            <IconButton icon="settings" label="Settings" />
            <IconButton icon="eye" label="Visible" active={on} onClick={() => setOn(!on)} />
            <IconButton icon="trash" label="Delete" disabled />
          </div>
        </section>
        <section>
          <h4>Fields</h4>
          <div className="showcase__row">
            <Field label="Name" hint="Hint text">{(p) => <TextInput {...p} defaultValue="Main stream" />}</Field>
            <Field label="Server" error="Invalid address">{(p) => <TextInput {...p} defaultValue="rtmp://" />}</Field>
            <Field label="Encoder">{(p) => <Select {...p}><option>NVENC H.264</option><option>x264</option></Select>}</Field>
            <Field label="Disabled">{(p) => <TextInput {...p} disabled defaultValue="locked" />}</Field>
          </div>
          <div className="showcase__row">
            <Checkbox label="Checkbox" defaultChecked />
            <Checkbox label="Disabled" disabled />
            <Switch checked={on} onChange={setOn} label="Switch" />
            <Switch checked={false} onChange={() => undefined} label="Off" />
            <input type="range" aria-label="Slider" defaultValue={60} />
          </div>
        </section>
        <section>
          <h4>Status</h4>
          <div className="showcase__row">
            {TONES.map((t) => <Badge key={t} tone={t}>{t}</Badge>)}
          </div>
          <div className="showcase__row showcase__meters">
            <Meter magnitudeDb={-30} peakDb={-24} label="low" />
            <Meter magnitudeDb={-14} peakDb={-10} label="mid" />
            <Meter magnitudeDb={-4} peakDb={-2} label="high" />
          </div>
          <div className="showcase__stack">
            <Notice tone="info" title="Info">Neutral information.</Notice>
            <Notice tone="ok" title="Success">Saved.</Notice>
            <Notice tone="warn" title="Warning">Disk space is low.</Notice>
            <Notice tone="danger" title="Error">Could not connect to the server.</Notice>
          </div>
        </section>
        <section>
          <h4>Tabs, popover, list</h4>
          <Tabs idBase="sc" label="demo" value={tab} onChange={setTab} items={[{ id: 'a', label: 'Profiles' }, { id: 'b', label: 'Targets' }, { id: 'c', label: 'Disabled', disabled: true }]} />
          <div className="showcase__row">
            <Button onClick={(e) => setPop(pop ? null : e.currentTarget)}>Popover</Button>
            {pop && <Popover anchor={pop} label="demo" onClose={() => setPop(null)}>Popover content: flat and opaque.</Popover>}
          </div>
          <ListRow leading={<Icon name="live" />} title="Channel A" sub="rtmp.example · 6000 kbps" status={<Badge tone="live">LIVE</Badge>} actions={<IconButton small icon="more" label="More" />} tone="live" />
          <ListRow leading={<Icon name="link" />} title="Channel B" sub="idle" status={<Badge>Idle</Badge>} selected />
          <ListRow leading={<Icon name="warning" />} title="Channel C" sub="reconnecting" status={<Badge tone="warn">Reconnecting</Badge>} tone="warn" />
        </section>
        <section>
          <h4>Icons</h4>
          <div className="showcase__row showcase__icons">
            {ICONS.map((n) => <span key={n} title={n}><Icon name={n} size={20} /></span>)}
          </div>
        </section>
      </div>
    </Dialog>
  );
}

/**
 * Test bundle only (?popupTest=1): real design-system menu, popover and tooltip placed over the
 * native preview area, to check by eye (and by screenshot) that they are cut out of the video.
 */
export function PopupShot() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <div ref={setAnchor} className="popup-shot__anchor" />
      {anchor && (
        <Popover anchor={anchor} label="popup shot" onClose={() => undefined}>
          <Notice tone="warn" title="Popover over the preview">Flat and opaque; the video is cut out behind it.</Notice>
          <div className="showcase__row">
            <Button variant="primary" small>OK</Button>
            <Button small>Cancel</Button>
          </div>
        </Popover>
      )}
      <ContextMenu
        x={Math.round(window.innerWidth * 0.3)}
        y={Math.round(window.innerHeight * 0.2)}
        onClose={() => undefined}
        items={[
          { label: 'Rename', onSelect: () => undefined },
          { label: 'Visible', checked: true, onSelect: () => undefined },
          { label: 'Delete', separator: true, onSelect: () => undefined },
        ]}
      />
    </>
  );
}
