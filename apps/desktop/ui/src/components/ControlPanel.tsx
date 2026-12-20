import { useApp } from '../app/context';
import { useT } from '../i18n';
import { BroadcastBar } from './BroadcastBar';
import { IconButton } from './ui/IconButton';
import { Panel } from './ui/Panel';

/**
 * Broadcast and recording controls (Phase 14): the bottom right of the
 * workspace. The controls themselves are BroadcastBar (unchanged behaviour,
 * test ids and the confirmation before ending a live broadcast). The
 * pre-broadcast check and the settings are secondary icons in the header;
 * the check opens a dialog and is never a large button in the main area.
 */
export function ControlPanel() {
  const t = useT();
  const { openPreflight, openConfig } = useApp();
  return (
    <Panel
      title={t('controls.title')}
      className="area-controls"
      bodyClassName="controls__body"
      actions={
        <span className="controls__tools">
          <IconButton icon="check" label={t('p13.pre.open')} small onClick={openPreflight} data-testid="bcast-preflight" />
          <IconButton icon="settings" label={t('controls.settings')} small onClick={() => openConfig('profile')} data-testid="controls-settings" />
        </span>
      }
    >
      <BroadcastBar />
    </Panel>
  );
}
