import { useEffect } from 'react';
import { useApp } from '../app/context';
import type { ProfileDoc } from '../protocol/types';

/**
 * Diagnostics only (?measure=N, test bundle / dev server): sets the active
 * profile to N channels (test settings folder only), optionally opens a state
 * (&studio=1, &open=1 = first channel's details, &live=1 = start all on the
 * local test servers, &confirm=1 = then press "end broadcast") and logs the geometry of the main areas as one
 * `MEASURE {...}` line, so before/after layouts can be compared with numbers
 * (Phase 12). Selectors work for the pre-Phase-12 layout too.
 */
let done = false;

const rect = (el: Element | null) => {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
};

export function Measure({ channels, studio, open, live, confirm, quitMs }: { channels: number; studio: boolean; open: boolean; live: boolean; confirm: boolean; quitMs: number }) {
  const { bridge, state } = useApp();
  const ready = state.engineReady && !!state.config && !!state.scenes;
  useEffect(() => {
    if (!ready || done) return;
    done = true;
    const log = (text: string) => void bridge.request('diag.log', { text }).catch(() => undefined);
    const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));
    void (async () => {
      try {
        const snap = await bridge.request<{ activeProfileId: string; items: { profile: ProfileDoc[] } }>('config.list');
        let profile = snap.items.profile.find((p) => p.id === snap.activeProfileId);
        if (profile && channels >= 0) {
          if (profile.outputs.length > channels) {
            await bridge.request('config.update', { kind: 'profile', id: profile.id, data: { outputs: profile.outputs.slice(0, channels) } });
          }
          // One after the other on purpose (the host saves each change); a promise chain, not await in a loop.
          const profileId = profile.id;
          await Array.from({ length: Math.max(0, channels - profile.outputs.length) }).reduce<Promise<unknown>>(
            (p) => p.then(() => bridge.request('config.create', { kind: 'streamPreset', addToProfileId: profileId })),
            Promise.resolve(),
          );
          const again = await bridge.request<{ activeProfileId: string; items: { profile: ProfileDoc[] } }>('config.list');
          profile = again.items.profile.find((p) => p.id === again.activeProfileId);
        }
        if (studio) await bridge.request('studio.set', { enabled: true });
        await sleep(1500);
        if (live) await bridge.request('output.startAll').catch(() => undefined);
        if (live) await sleep(5000);
        if (confirm) document.querySelector<HTMLElement>('[data-testid=bcast-stop]')?.click();
        if (open) document.querySelector<HTMLElement>('[data-testid=channel-tile]')?.click();
        await sleep(800);
        const m = {
          n: profile?.outputs.length ?? -1,
          vw: window.innerWidth,
          vh: window.innerHeight,
          theme: document.documentElement.dataset.theme,
          body: rect(document.querySelector('.app-body')),
          slot: rect(document.querySelector('[data-testid=preview-slot]')),
          rail: rect(document.querySelector('[data-testid=channel-rail]') ?? document.querySelector('.area-outputs')),
          controls: rect(document.querySelector('.area-controls')),
          mixer: rect(document.querySelector('.area-mixer')),
          scenes: rect(document.querySelector('.area-scenes')),
          dock: rect(document.querySelector('.area-dock')),
          detail: rect(document.querySelector('[data-testid=channel-detail]')),
        };
        log(`MEASURE ${JSON.stringify(m)}`);
        // &quit=<ms>: leave cleanly (stops the outputs) after the capture script took its picture.
        if (quitMs > 0) {
          await sleep(quitMs);
          await bridge.request('app.quit', { confirmed: true }).catch(() => undefined);
        }
      } catch (e) {
        log(`MEASURE failed ${e instanceof Error ? e.message : String(e)}`);
      }
    })();
  }, [ready, bridge, channels, studio, open, live, confirm, quitMs]);
  return null;
}
