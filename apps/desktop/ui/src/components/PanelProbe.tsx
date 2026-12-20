import { useEffect } from 'react';
import { useApp } from '../app/context';

/**
 * Diagnostics only (dev server / test bundle): a detached panel window reports what it sees to the
 * host log ("PANELWIN ..."), so a test can prove that the second window follows the same engine,
 * state and settings as the main window. Never part of the product build.
 */
export function PanelProbe({ panel }: { panel: string }) {
  const { bridge, state } = useApp();
  const scene = state.scenes?.currentSceneId ?? '';
  const live = Object.values(state.outputs).filter((o) => o.state === 'Streaming').length;
  const theme = document.documentElement.dataset.theme ?? '';
  const lang = document.documentElement.lang;
  useEffect(() => {
    // a tick later: the panel itself has rendered with this state by then
    const id = window.setTimeout(() => {
      const bcast = document.querySelector('[data-testid="bcast-stop"]') ? 'stop' : document.querySelector('[data-testid="bcast-start"]') ? 'start' : '-';
      const tiles = document.querySelectorAll('[data-testid="channel-tile"][data-state="Streaming"]').length;
      void bridge
        .request('diag.log', { text: `PANELWIN ${panel} ready=${state.engineReady} scene=${scene} live=${live} bcast=${bcast} tilesLive=${tiles} theme=${theme} lang=${lang} w=${window.innerWidth}` })
        .catch(() => undefined);
    }, 400);
    return () => window.clearTimeout(id);
  }, [bridge, panel, state.engineReady, scene, live, theme, lang]);
  return null;
}
