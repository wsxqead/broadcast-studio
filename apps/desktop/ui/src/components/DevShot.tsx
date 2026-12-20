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
 *   channelAdd | channelAddTwitch | preflight | video | portrait — Phase 13 dialogs (portrait: canvas 1080x1920, output 720x1280 first)
 *   filters    — filter panel of the first source with video filters (Phase 5.5)
 */
import { DEV_SHOT_EVENT } from '../app/devEvents';
let done = false;

export function DevShot({ shot }: { shot: string }) {
  const { bridge, state, editSource, openDocks, openHotkeys, openFilters, openUpdate, openChannelAdd, openPreflight, openConfig } = useApp();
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
      case 'channelAdd':
        later(1200, () => openChannelAdd());
        break;
      case 'channelAddTwitch':
        later(1200, () => openChannelAdd());
        later(2000, () => document.querySelector<HTMLElement>('[data-testid=platform-card-twitch]')?.click());
        break;
      case 'preflight':
        later(1200, () => openPreflight());
        break;
      case 'video':
        later(1200, () => openConfig('profile', state.config?.activeProfileId));
        break;
      case 'portraitMain':
        void bridge
          .request('config.update', { kind: 'profile', id: state.config?.activeProfileId ?? '', data: { video: { baseWidth: 1080, baseHeight: 1920, outputWidth: 720, outputHeight: 1280, fps: 30 } } })
          .catch(() => undefined);
        break;
      case 'portrait':
        // Phase 13: portrait canvas (output 720x1280, 30 fps), then the profile editor on top of it.
        void bridge
          .request('config.update', { kind: 'profile', id: state.config?.activeProfileId ?? '', data: { video: { baseWidth: 1080, baseHeight: 1920, outputWidth: 720, outputHeight: 1280, fps: 30 } } })
          .then(() => later(2500, () => openConfig('profile', state.config?.activeProfileId)))
          .catch((e: unknown) => log(`portrait failed: ${e instanceof Error ? e.message : String(e)}`));
        break;
      default:
        log(`unknown shot ${shot}`);
    }
  }, [ready, shot, bridge, state, editSource, openDocks, openHotkeys, openFilters, openUpdate, openChannelAdd, openPreflight, openConfig]);
  return null;
}
