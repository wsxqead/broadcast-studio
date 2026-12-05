import { useEffect } from 'react';
import { useApp } from '../app/context';

/**
 * Diagnostics only (dev server, ?shot=...): opens one UI state so a test
 * script can capture our window (PrintWindow) or check that a native file
 * dialog really appears. Not reachable from the static build (no query).
 *   addSource  — "add source" type picker (SourcePanel listens to bs:devshot)
 *   menu       — source context menu on the first item
 *   props      — properties of the template's browser source, its scene on program
 *   fileDialog — dialog.openFile (path property "Browse…")
 *   export     — config.export of the active profile (Phase 5.1 file dialog)
 */
export const DEV_SHOT_EVENT = 'bs:devshot';
let done = false;

export function DevShot({ shot }: { shot: string }) {
  const { bridge, state, editSource } = useApp();
  const ready = state.engineReady && !!state.config && !!state.sources;
  useEffect(() => {
    if (!ready || done) return;
    done = true;
    const log = (text: string) => void bridge.request('diag.log', { text: `DEVSHOT ${text}` }).catch(() => undefined);
    const later = (ms: number, fn: () => void) => window.setTimeout(fn, ms);
    switch (shot) {
      case 'addSource':
      case 'menu':
        later(500, () => window.dispatchEvent(new CustomEvent(DEV_SHOT_EVENT, { detail: shot })));
        break;
      case 'props': {
        const scene = state.scenes?.scenes.find((s) => s.name === '브라우저 소스');
        void (scene ? bridge.request('scene.select', { sceneId: scene.id }) : Promise.resolve()).then(() => later(800, () => editSource('browser')));
        break;
      }
      case 'fileDialog':
        later(500, () =>
          void bridge
            .request<{ path: string }>('dialog.openFile', { mode: 'open', filter: 'Image Files (*.png *.jpg);;All Files (*.*)', defaultPath: '' }, 600000)
            .then((r) => log(`fileDialog chosen ${r.path.split('/').pop()}`))
            .catch((e: unknown) => log(`fileDialog closed: ${e instanceof Error ? e.message : String(e)}`)),
        );
        break;
      case 'export':
        later(500, () =>
          void bridge
            .request<{ file: string }>('config.export', { profileId: state.config?.activeProfileId ?? '' }, 600000)
            .then((r) => log(`export saved ${r.file}`))
            .catch((e: unknown) => log(`export closed: ${e instanceof Error ? e.message : String(e)}`)),
        );
        break;
      default:
        log(`unknown shot ${shot}`);
    }
  }, [ready, shot, bridge, state, editSource]);
  return null;
}
