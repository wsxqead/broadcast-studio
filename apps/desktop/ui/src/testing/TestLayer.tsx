import { useEffect } from 'react';
import { Dialog } from '../components/ui/Dialog';
import { useApp } from '../app/context';
import { testQuery as query } from '../app/testBuild';
import { AudioTest } from '../components/AudioTest';
import { ConfigTest } from '../components/ConfigTest';
import { DesignShowcase, PopupShot } from '../components/DesignShowcase';
import { DevShot } from '../components/DevShot';
import { DockTest } from '../components/DockTest';
import { EditorTest } from '../components/EditorTest';
import { IntegrationTest } from '../components/IntegrationTest';
import { Measure } from './Measure';
import { ObsImportTest } from '../components/ObsImportTest';
import { OverlayTest } from '../components/OverlayTest';
import { P13Test } from '../components/P13Test';
import { P14Test } from '../components/P14Test';
import { P15Test } from '../components/P15Test';
import { P16Test } from '../components/P16Test';
import { PanelProbe } from '../components/PanelProbe';
import { PlatformTest } from '../components/PlatformTest';
import { ProfileTest } from '../components/ProfileTest';
import { SceneTest } from '../components/SceneTest';
import { StudioTest } from '../components/StudioTest';
import type { HotkeyBinding } from '../protocol/types';

/**
 * All test scenarios and diagnostics of the UI, selected by query parameters
 * (?configTest=1 ...). Loaded lazily from App.tsx only when TEST_BUNDLE is true
 * (dev server or `vite build --mode test-bundle`), never in the product build.
 */
const n = (key: string) => Number(query.get(key) ?? 0);

export const testFlags = {
  overlayTest: query.get('overlayTest') === '1',
  designTest: query.get('designTest') === '1',
  popupTest: query.get('popupTest') === '1',
  theme: query.get('theme') ?? '',
  configTest: n('configTest'),
  platformTest: n('platformTest'),
  p13Test: n('p13Test'),
  p14Test: n('p14Test'),
  p15Test: n('p15Test'),
  p16Test: n('p16Test'),
  sceneTest: n('sceneTest'),
  studioTest: n('studioTest'),
  obsImportTest: n('obsImportTest'),
  editorTest: n('editorTest'),
  audioTest: n('audioTest'),
  dockTest: n('dockTest'),
  integrationTest: n('integrationTest'),
  integrationMinutes: Number(query.get('minutes') ?? 60),
  profileTest: n('profileTest'),
  devShot: query.get('shot') ?? '',
  measure: query.has('measure') ? Number(query.get('measure')) : -1,
  studio: query.get('studio') === '1',
  open: query.get('open') === '1',
  live: query.get('live') === '1',
  confirm: query.get('confirm') === '1',
  quitMs: n('quit'),
};

/** ?theme=light|dark: forces the theme for screenshots (re-asserted when the app applies the stored one). */
function useForcedTheme(theme: string) {
  useEffect(() => {
    if (theme !== 'light' && theme !== 'dark') return;
    const root = document.documentElement;
    const apply = () => {
      if (root.dataset.theme !== theme) root.dataset.theme = theme;
    };
    apply();
    const mo = new MutationObserver(apply);
    mo.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, [theme]);
}

export default function TestLayer({ slot, onHotkeys, panel }: { slot: 'topbar' | 'main' | 'window'; onHotkeys: (b: HotkeyBinding[]) => void; panel?: string }) {
  const { state } = useApp();
  useForcedTheme(testFlags.theme);
  const f = testFlags;
  if (slot === 'topbar') return f.overlayTest ? <OverlayTest /> : null;
  if (slot === 'window') return panel ? <PanelProbe panel={panel} /> : null;
  const ready = state.engineReady;
  return (
    <>
      {f.designTest && <DesignShowcase />}
      {f.popupTest && ready && <PopupShot />}
      {f.dockTest > 0 && ready && <DockTest mode={f.dockTest} onHotkeys={onHotkeys} />}
      {f.platformTest > 0 && ready && state.config && (
        <Dialog title="platformTest" actions={null}>
          <PlatformTest mode={f.platformTest} />
        </Dialog>
      )}
      {f.p13Test > 0 && ready && state.config && <P13Test mode={f.p13Test} />}
      {f.p14Test > 0 && ready && state.config && <P14Test mode={f.p14Test} />}
      {f.p15Test > 0 && ready && state.config && <P15Test mode={f.p15Test} />}
      {f.p16Test > 0 && ready && state.config && <P16Test mode={f.p16Test} />}
      {f.configTest > 0 && ready && state.config && (
        <Dialog title="configTest" actions={null}>
          <ConfigTest mode={f.configTest} />
        </Dialog>
      )}
      {f.audioTest > 0 && ready && <AudioTest mode={f.audioTest} />}
      {f.sceneTest > 0 && ready && <SceneTest mode={f.sceneTest} />}
      {f.studioTest > 0 && ready && <StudioTest mode={f.studioTest} />}
      {f.obsImportTest > 0 && ready && <ObsImportTest mode={f.obsImportTest} />}
      {f.editorTest > 0 && ready && <EditorTest mode={f.editorTest} />}
      {f.integrationTest > 0 && ready && <IntegrationTest mode={f.integrationTest} minutes={f.integrationMinutes} />}
      {f.profileTest > 0 && ready && <ProfileTest mode={f.profileTest} />}
      {f.devShot && <DevShot shot={f.devShot} />}
      {f.measure >= 0 && <Measure channels={f.measure} studio={f.studio} open={f.open} live={f.live} confirm={f.confirm} quitMs={f.quitMs} />}
    </>
  );
}
