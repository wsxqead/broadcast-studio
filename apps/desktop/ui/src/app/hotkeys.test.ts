import { describe, expect, it } from 'vitest';
import { columnDocks } from '../components/DockColumn';
import { dockUrlValid } from '../components/DockManager';
import type { DockInfo, HotkeyBinding } from '../protocol/types';
import { initialState, reducer } from '../state/store';
import { chordOf, findBinding, firstDuplicate, formatChord, isEditableTarget, needsModifier } from './hotkeys';

const b = (over: Partial<HotkeyBinding>): HotkeyBinding => ({ action: 'record.start', code: 'F9', ctrl: false, alt: false, shift: false, global: false, ...over });

describe('keyboard shortcuts (Phase 5.5)', () => {
  it('builds chords from key events, ignoring modifier keys alone', () => {
    expect(chordOf({ code: 'KeyS', ctrlKey: true, altKey: false, shiftKey: true })).toEqual({ code: 'KeyS', ctrl: true, alt: false, shift: true });
    expect(chordOf({ code: 'ShiftLeft', ctrlKey: false, altKey: false, shiftKey: true })).toBeNull();
  });
  it('formats chords for display', () => {
    expect(formatChord({ code: 'KeyS', ctrl: true, alt: false, shift: true })).toBe('Ctrl+Shift+S');
    expect(formatChord({ code: 'Digit1', ctrl: false, alt: true, shift: false })).toBe('Alt+1');
    expect(formatChord({ code: 'Numpad3', ctrl: true, alt: false, shift: false })).toBe('Ctrl+Num 3');
  });
  it('matches only local bindings (global ones come through Windows)', () => {
    const list = [b({ code: 'F8', action: 'scene.select', arg: 's1' }), b({ code: 'F9', global: true })];
    expect(findBinding(list, { code: 'F8', ctrl: false, alt: false, shift: false })?.arg).toBe('s1');
    expect(findBinding(list, { code: 'F9', ctrl: false, alt: false, shift: false })).toBeUndefined();
    expect(findBinding(list, { code: 'F8', ctrl: true, alt: false, shift: false })).toBeUndefined();
  });
  it('needs Ctrl or Alt except for function keys; finds duplicates', () => {
    expect(needsModifier({ code: 'KeyR', ctrl: false, alt: false, shift: true })).toBe(true);
    expect(needsModifier({ code: 'F12', ctrl: false, alt: false, shift: false })).toBe(false);
    expect(needsModifier({ code: 'F25', ctrl: false, alt: false, shift: false })).toBe(true);
    expect(firstDuplicate([b({}), b({ code: 'F10' }), b({ action: 'record.stop' })])).toBe(2);
    expect(firstDuplicate([b({}), b({ shift: true })])).toBe(-1);
  });
  it('never triggers while typing', () => {
    // Element stand-ins (the unit tests run without a DOM).
    const el = (tagName: string, isContentEditable = false) => ({ tagName, isContentEditable }) as unknown as EventTarget;
    expect(isEditableTarget(el('INPUT'))).toBe(true);
    expect(isEditableTarget(el('SELECT'))).toBe(true);
    expect(isEditableTarget(el('DIV', true))).toBe(true);
    expect(isEditableTarget(el('DIV'))).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });
});

const dock = (over: Partial<DockInfo>): DockInfo => ({
  id: 'd1',
  name: 'A',
  url: 'https://example.invalid/',
  storage: 'shared',
  hiddenPolicy: 'keep',
  side: 'right',
  visible: true,
  muted: true,
  floating: false,
  size: 1,
  status: 'loaded',
  error: '',
  httpStatus: 200,
  title: '',
  currentUrl: '',
  canGoBack: false,
  canGoForward: false,
  audioPlaying: false,
  live: true,
  blocked: '',
  blockedCount: 0,
  dataClears: 0,
  messagesDropped: 0,
  ...over,
});

describe('browser docks (Phase 5.5)', () => {
  it('accepts only http(s) addresses without credentials', () => {
    expect(dockUrlValid('https://chat.example.invalid/room?x=1')).toBe(true);
    expect(dockUrlValid('http://localhost:5173/a')).toBe(true);
    for (const bad of ['file:///C:/x', 'javascript:alert(1)', 'data:text/html,x', 'https://', 'https://u:p@host/', 'https://host/a b', 'ftp://host/'])
      expect(dockUrlValid(bad)).toBe(false);
  });
  it('a column shows its visible, docked docks', () => {
    const list = [dock({ id: 'a' }), dock({ id: 'b', side: 'left' }), dock({ id: 'c', visible: false }), dock({ id: 'd', floating: true })];
    expect(columnDocks(list, 'right').map((d) => d.id)).toEqual(['a']);
    expect(columnDocks(list, 'left').map((d) => d.id)).toEqual(['b']);
  });
  it('dock and transition events update the state', () => {
    let s = reducer(initialState, { type: 'event', event: 'dock.changed', data: { docks: [dock({})], environment: 'ready', environmentError: '', maxDocks: 16 } });
    expect(s.docks?.docks).toHaveLength(1);
    s = reducer(s, {
      type: 'event',
      event: 'scene.changed',
      data: { scenes: [{ id: 's1', name: 'S' }], currentSceneId: 's1', transitioning: true, pendingSceneId: 's2', sources: { sceneId: 's1', items: [] } },
    } as never);
    expect(s.scenes?.transitioning).toBe(true);
    expect(s.scenes?.pendingSceneId).toBe('s2');
  });
});
