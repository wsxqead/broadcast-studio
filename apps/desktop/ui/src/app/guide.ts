// Feature guide steps (Phase 14). Each step points at one or more elements of the
// finished main screen (CSS selectors; the union rectangle is highlighted).
// A missing target (a panel the user hid) is not an error: the card then says where
// the panel can be shown again.

import type { MessageKey } from '../i18n';

export interface GuideStep {
  id: string;
  /** Elements to highlight; the first non-empty match is used per selector. */
  targets: string[];
  title: MessageKey;
  body: MessageKey;
  /** Shown when none of the targets exists. */
  missing?: MessageKey;
}

export const GUIDE_STEPS: readonly GuideStep[] = [
  { id: 'channel', targets: ['[data-guide="channel-add"]'], title: 'guide.channel.title', body: 'guide.channel.body' },
  { id: 'preview', targets: ['.area-preview'], title: 'guide.preview.title', body: 'guide.preview.body' },
  { id: 'scenes', targets: ['.area-scenes', '.area-sources'], title: 'guide.scenes.title', body: 'guide.scenes.body', missing: 'guide.scenes.missing' },
  { id: 'mixer', targets: ['.area-mixer'], title: 'guide.mixer.title', body: 'guide.mixer.body', missing: 'guide.mixer.missing' },
  { id: 'controls', targets: ['.area-controls'], title: 'guide.controls.title', body: 'guide.controls.body' },
  { id: 'tools', targets: ['[data-guide="tools"]', '[data-guide="profile"]'], title: 'guide.tools.title', body: 'guide.tools.body' },
];

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Union of the rectangles of the first element matching each selector (null when none exists). */
export function targetBox(selectors: readonly string[], root: ParentNode = document): Box | null {
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const sel of selectors) {
    const el = root.querySelector<HTMLElement>(sel);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    x1 = Math.min(x1, r.left);
    y1 = Math.min(y1, r.top);
    x2 = Math.max(x2, r.right);
    y2 = Math.max(y2, r.bottom);
  }
  return x1 === Infinity ? null : { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

/**
 * Where the card goes: below a target in the upper part of the window, above a
 * target in the lower part, else beside it (right if there is room). Clamped to
 * the window. A centred card when there is no target.
 */
export function cardPosition(target: Box | null, card: { width: number; height: number }, view: { width: number; height: number }, gap = 12): { left: number; top: number } {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  if (!target) return { left: Math.round((view.width - card.width) / 2), top: Math.round((view.height - card.height) / 2) };
  const cx = target.x + target.width / 2;
  const cy = target.y + target.height / 2;
  let left: number;
  let top: number;
  if (target.height > view.height * 0.5 && target.x + target.width + card.width + gap < view.width) {
    // tall target (the preview, the rail): beside it
    left = target.x + target.width + gap;
    top = target.y + gap;
    if (target.width > view.width * 0.5) {
      // wide and tall (the preview): inside its lower-right part would cover video, so go below the header
      left = target.x + target.width - card.width - gap;
      top = target.y + target.height - card.height - gap;
    }
  } else if (cy > view.height * 0.5) {
    left = cx - card.width / 2;
    top = target.y - card.height - gap;
  } else {
    left = cx - card.width / 2;
    top = target.y + target.height + gap;
  }
  return { left: Math.round(clamp(left, 8, view.width - card.width - 8)), top: Math.round(clamp(top, 8, view.height - card.height - 8)) };
}
