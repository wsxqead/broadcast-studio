import type { Command } from '../protocol/types';

/**
 * UI action layer (Phase 9.0). The one place where user intents become host
 * commands: components call `actions.sceneSelect(id)` instead of spelling
 * command names and parameter objects, so a redesigned UI keeps the same
 * contract (apps/desktop/protocol/protocol.json, checked in actions.test.ts).
 * Every action resolves false (and the shell shows a notice) when the host refuses.
 */
export type Run = (cmd: Command, params?: Record<string, unknown>) => Promise<boolean>;

/** Runs `go`, after a confirmation if the setting named `setting` asks for one. */
export type Ask = (setting: 'confirmStreamStart' | 'confirmStreamStop', go: () => Promise<boolean>) => Promise<boolean>;

export function createActions(run: Run, ask: Ask = (_setting, go) => go()) {
  return {
    // scenes
    sceneSelect: (sceneId: string) => run('scene.select', { sceneId }),
    sceneCreate: (name: string) => run('scene.create', { name }),
    sceneRename: (sceneId: string, name: string) => run('scene.rename', { sceneId, name }),
    sceneDuplicate: (sceneId: string, name: string) => run('scene.duplicate', { sceneId, name }),
    sceneCreatePortrait: (sceneId: string, name: string) => run('scene.createPortrait', { sceneId, name }),
    sceneLinkPortrait: (sceneId: string, portraitSceneId: string) => run('scene.linkPortrait', { sceneId, portraitSceneId }),
    sceneEditPortrait: (sceneId: string) => run('scene.editPortrait', { sceneId }),
    sceneRemove: (sceneId: string) => run('scene.remove', { sceneId }),
    sceneMove: (sceneId: string, index: number) => run('scene.move', { sceneId, index }),
    transitionSetType: (type: string) => run('transition.set', { type }),
    transitionSetDuration: (durationMs: number) => run('transition.set', { durationMs }),
    transitionAdd: (type: string, name: string) => run('transition.add', { type, name }),
    transitionRename: (id: string, name: string) => run('transition.rename', { id, name }),
    transitionRemove: (id: string) => run('transition.remove', { id }),
    transitionSetQuick: (items: { type: string; durationMs: number }[]) => run('transition.setQuick', { items }),
    studioSetDuplicate: (duplicate: boolean) => run('studio.set', { duplicate }),
    studioSetDuplicateSources: (duplicateSources: boolean) => run('studio.set', { duplicateSources }),
    studioSetVertical: (vertical: boolean) => run('studio.set', { vertical }),
    // outputs and recording
    outputStart: (id: string) => ask('confirmStreamStart', () => run('output.start', { id })),
    outputStop: (id: string) => ask('confirmStreamStop', () => run('output.stop', { id })),
    outputStartAll: () => ask('confirmStreamStart', () => run('output.startAll')),
    outputStopAll: () => ask('confirmStreamStop', () => run('output.stopAll')),
    recordingStop: () => run('recording.stop'),
    // audio
    audioSetVolume: (id: string, volumeDb: number) => run('audio.setVolume', { id, volumeDb }),
    audioSetMuted: (id: string, muted: boolean) => run('audio.setMuted', { id, muted }),
    audioSetMonitoring: (id: string, monitoring: boolean) => run('audio.setAdvanced', { id, monitoring }),
    // studio mode
    studioSetEnabled: (enabled: boolean) => run('studio.set', { enabled }),
    studioSetSwap: (swap: boolean) => run('studio.set', { swap }),
    studioTransition: () => run('studio.transition'),
    studioQuickTransition: (type: string, durationMs: number) => run('studio.transition', { type, durationMs }),
    sceneSetTransition: (sceneId: string, type: string, durationMs: number) => run('scene.setTransition', { sceneId, type, durationMs }),
  };
}

export type Actions = ReturnType<typeof createActions>;
