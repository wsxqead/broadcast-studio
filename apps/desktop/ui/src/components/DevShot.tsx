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
 *   docks      — browser dock manager (Phase 5.5)
 *   hotkeys    — keyboard shortcut settings (Phase 5.5)
 *   update     — update dialog (Phase 7)
 *   filters    — filter panel of the first source with video filters (Phase 5.5)
 */
import { DEV_SHOT_EVENT } from '../app/devEvents';
let done = false;

export function DevShot({ shot }: { shot: string }) {
  const { bridge, state, editSource, openDocks, openHotkeys, openFilters, openUpdate } = useApp();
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
      case 'obsImport':
        // Phase 6.2: the import dialog with its conversion preview (the host was started with --obs-config-dir).
        later(1200, () => window.dispatchEvent(new CustomEvent(DEV_SHOT_EVENT, { detail: 'obsImport' })));
        break;
      case 'studio':
        // Phase 6.1: studio mode on (Preview = the scene after Program).
        void bridge.request('studio.set', { enabled: true }).catch(() => undefined);
        break;
      case 'docks':
        later(1500, () => openDocks());
        break;
      case 'hotkeys':
        later(1500, () => openHotkeys());
        break;
      case 'update':
        // Phase 7: update dialog (the host was started with a local test feed: --update-url)
        later(1500, () => openUpdate());
        break;
      case 'filters':
        // The dockTest colour source (with video filters) when it exists.
        void bridge
          .request<{ sources: { id: string; name: string }[] }>('source.listAll')
          .then((r) => r.sources.find((s) => s.name === 'DT red')?.id ?? state.sources?.items.find((i) => !i.isScene && !i.hasAudio)?.sourceId)
          .then((id) => later(1500, () => id && openFilters(id)));
        break;
      default:
        log(`unknown shot ${shot}`);
    }
  }, [ready, shot, bridge, state, editSource, openDocks, openHotkeys, openFilters, openUpdate]);
  return null;
}
