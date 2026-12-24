// Keyboard shortcuts in the control UI (Phase 5.5). The host validates and
// stores the list (hotkey.set) and registers the global ones; this module only
// matches keys pressed in this WebView and formats chords for display.

import type { HotkeyBinding } from '../protocol/types';

export interface Chord {
  code: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

/** Modifier keys alone are not a chord. */
const MODIFIER_CODES = new Set(['ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight', 'MetaLeft', 'MetaRight']);

export function chordOf(e: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey'>): Chord | null {
  if (!e.code || MODIFIER_CODES.has(e.code)) return null;
  return { code: e.code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey };
}

export function sameChord(a: Chord, b: Chord): boolean {
  return a.code === b.code && a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift;
}

/** "Ctrl+Shift+S", "Alt+1", "Num 1", "F9". */
export function formatChord(c: Chord): string {
  const key = c.code.startsWith('Key')
    ? c.code.slice(3)
    : c.code.startsWith('Digit')
      ? c.code.slice(5)
      : c.code.startsWith('Numpad') && /^Numpad\d$/.test(c.code)
        ? `Num ${c.code.slice(6)}`
        : c.code;
  return [c.ctrl && 'Ctrl', c.alt && 'Alt', c.shift && 'Shift', key].filter(Boolean).join('+');
}

/** Typing into these never triggers a shortcut. */
export function isEditableTarget(el: EventTarget | null): boolean {
  const e = el as HTMLElement | null;
  if (!e || typeof e.tagName !== 'string') return false;
  return e.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.tagName);
}

/**
 * The local binding for this chord. Global bindings are left out: Windows
 * delivers them through WM_HOTKEY (the key never reaches the page).
 */
export function findBinding(bindings: readonly HotkeyBinding[], chord: Chord): HotkeyBinding | undefined {
  return bindings.find((b) => !b.global && !b.action.startsWith('audio.pushTo') && sameChord(b, chord));
}

/** Same check as the host (needs Ctrl or Alt unless F1–F24); for immediate feedback in the editor. */
export function needsModifier(c: Chord): boolean {
  return !c.ctrl && !c.alt && !/^F([1-9]|1\d|2[0-4])$/.test(c.code);
}

/** Index of the first binding whose chord repeats an earlier one, or -1. */
export function firstDuplicate(bindings: readonly Chord[]): number {
  for (let i = 1; i < bindings.length; i += 1) if (bindings.slice(0, i).some((b) => sameChord(b, bindings[i]))) return i;
  return -1;
}
