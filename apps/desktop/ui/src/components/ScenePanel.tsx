import { useState } from 'react';
import { useApp } from '../app/context';
import { useT } from '../i18n';
import type { SceneInfo } from '../protocol/types';
import { Button } from './ui/Button';
import { ContextMenu, type MenuItem } from './ui/Menu';
import { Panel } from './ui/Panel';
import { ConfirmDialog, NameDialog } from './ui/Prompt';

type SceneDialog = { kind: 'add' | 'rename' | 'duplicate' | 'remove'; scene?: SceneInfo } | null;

/** First "Scene N" that is not taken (the host adds a suffix if it still is). */
export function nextName(pattern: (n: number) => string, taken: readonly string[]): string {
  for (let n = 1; ; n += 1) {
    const name = pattern(n);
    if (!taken.includes(name)) return name;
  }
}

/**
 * Scene transition (Phase 5.5): type and duration, saved in the scene
 * collection. While one runs, a click on another scene waits for its end
 * (the last one asked for wins); the host reports both states.
 */
function TransitionBar() {
  const { state, run } = useApp();
  const t = useT();
  const tr = state.transition;
  // Text being typed (null = show the host's value).
  const [draft, setDraft] = useState<string | null>(null);
  if (!tr) return null;
  const ms = draft ?? String(tr.durationMs);
  const fixed = tr.types.find((x) => x.id === tr.type)?.fixed ?? false;
  const transitioning = !!state.scenes?.transitioning;
  const pending = state.scenes?.scenes.find((s) => s.id === state.scenes?.pendingSceneId);
  const n = Number(ms);
  const valid = Number.isInteger(n) && n >= tr.minDurationMs && n <= tr.maxDurationMs;
  const commit = () => {
    if (valid && n !== tr.durationMs) void run('transition.set', { durationMs: n });
    setDraft(null);
  };
  return (
    <div className="transition-bar small" data-testid="transition-bar">
      <select
        aria-label={t('transition.type')}
        title={t('transition.type')}
        value={tr.type}
        disabled={transitioning}
        onChange={(e) => void run('transition.set', { type: e.target.value })}
      >
        {tr.types
          .filter((x) => x.available)
          .map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
      </select>
      <input
        type="number"
        className="transition-bar__ms"
        aria-label={t('transition.duration')}
        title={t('transition.durationHint', { min: tr.minDurationMs, max: tr.maxDurationMs })}
        min={tr.minDurationMs}
        max={tr.maxDurationMs}
        step={50}
        value={ms}
        disabled={fixed || transitioning}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
      <span className="muted">ms</span>
      {transitioning && <span className="transition-bar__state">{pending ? t('transition.pending', { name: pending.name }) : t('transition.running')}</span>}
    </div>
  );
}

export function ScenePanel() {
  const { state, run } = useApp();
  const t = useT();
  const scenes = state.scenes;
  const list = scenes?.scenes ?? [];
  const programId = scenes?.currentSceneId;
  // Studio mode (Phase 6.1): the list prepares the Preview scene; Program changes with the transition button.
  const studioOn = !!scenes?.studio?.enabled;
  const previewId = studioOn ? scenes?.studio?.previewSceneId : undefined;
  const currentId = studioOn ? previewId : programId; // the scene the buttons and menus act on
  const current = list.find((s) => s.id === currentId);
  const [dialog, setDialog] = useState<SceneDialog>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; scene: SceneInfo } | null>(null);
  const ready = state.engineReady;

  const move = (s: SceneInfo, delta: number) => {
    const index = list.findIndex((x) => x.id === s.id) + delta;
    if (index >= 0 && index < list.length) void run('scene.move', { sceneId: s.id, index });
  };
  const menuItems = (s: SceneInfo): MenuItem[] => {
    const i = list.findIndex((x) => x.id === s.id);
    return [
      { label: t('scenes.rename'), onSelect: () => setDialog({ kind: 'rename', scene: s }) },
      { label: t('scenes.duplicate'), onSelect: () => setDialog({ kind: 'duplicate', scene: s }) },
      { label: t('scenes.moveUp'), onSelect: () => move(s, -1), disabled: i <= 0, separator: true },
      { label: t('scenes.moveDown'), onSelect: () => move(s, 1), disabled: i >= list.length - 1 },
      { label: t('scenes.remove'), onSelect: () => setDialog({ kind: 'remove', scene: s }), disabled: list.length <= 1, separator: true },
      { label: t('scenes.add'), onSelect: () => setDialog({ kind: 'add' }) },
    ];
  };

  const actions = (
    <span className="panel-tools">
      <Button small title={t('scenes.add')} aria-label={t('scenes.add')} disabled={!ready} onClick={() => setDialog({ kind: 'add' })}>
        +
      </Button>
      <Button
        small
        title={t('scenes.remove')}
        aria-label={t('scenes.remove')}
        disabled={!ready || !current || list.length <= 1}
        onClick={() => current && setDialog({ kind: 'remove', scene: current })}
      >
        −
      </Button>
      <Button small title={t('scenes.moveUp')} aria-label={t('scenes.moveUp')} disabled={!ready || !current || list[0]?.id === currentId} onClick={() => current && move(current, -1)}>
        ▲
      </Button>
      <Button
        small
        title={t('scenes.moveDown')}
        aria-label={t('scenes.moveDown')}
        disabled={!ready || !current || list[list.length - 1]?.id === currentId}
        onClick={() => current && move(current, 1)}
      >
        ▼
      </Button>
    </span>
  );

  return (
    <Panel title={t('scenes.title')} className="area-scenes" actions={actions}>
      <ul className="list" data-testid="scene-list">
        {list.map((s) => {
          const isCurrent = s.id === currentId; // read back from the engine
          const isProgram = studioOn && s.id === programId;
          return (
            <li key={s.id}>
              <button
                type="button"
                className={`list__item${isCurrent ? ' list__item--selected' : ''}`}
                aria-pressed={isCurrent}
                title={studioOn ? (isProgram ? t('scenes.program') : isCurrent ? t('scenes.preview') : undefined) : isCurrent ? t('scenes.current') : undefined}
                disabled={!ready}
                onClick={() => void run('scene.select', { sceneId: s.id })}
                onDoubleClick={() => setDialog({ kind: 'rename', scene: s })}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ x: e.clientX, y: e.clientY, scene: s });
                }}
              >
                {s.name}
                {studioOn && isProgram && <span className="scene-badge scene-badge--program">PGM</span>}
                {studioOn && isCurrent && <span className="scene-badge scene-badge--preview">PVW</span>}
              </button>
            </li>
          );
        })}
      </ul>
      <TransitionBar />
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.scene)} onClose={() => setMenu(null)} />}
      {dialog?.kind === 'add' && (
        <NameDialog
          title={t('scenes.addTitle')}
          initial={nextName((n) => t('scenes.defaultName', { n }), list.map((s) => s.name))}
          onSubmit={(name) => run('scene.create', { name })}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'rename' && dialog.scene && (
        <NameDialog
          title={t('scenes.renameTitle')}
          initial={dialog.scene.name}
          onSubmit={(name) => run('scene.rename', { sceneId: dialog.scene?.id, name })}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'duplicate' && dialog.scene && (
        <NameDialog
          title={t('scenes.duplicateTitle')}
          initial={t('scenes.copyName', { name: dialog.scene.name })}
          hint={t('scenes.duplicateHint')}
          onSubmit={(name) => run('scene.duplicate', { sceneId: dialog.scene?.id, name })}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'remove' && dialog.scene && (
        <ConfirmDialog
          title={t('scenes.removeTitle')}
          confirmLabel={t('cfg.delete')}
          onConfirm={() => run('scene.remove', { sceneId: dialog.scene?.id })}
          onCancel={() => setDialog(null)}
        >
          <p>{t('scenes.removeBody', { name: dialog.scene.name })}</p>
          {dialog.scene.id === programId && <p className="small warning">{t('scenes.removeProgram')}</p>}
        </ConfirmDialog>
      )}
    </Panel>
  );
}
