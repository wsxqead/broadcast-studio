import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { useState } from 'react';
import { useApp } from '../app/context';
import { useT } from '../i18n';
import type { SceneInfo } from '../protocol/types';
import { IconButton } from './ui/IconButton';
import { ContextMenu, type MenuItem } from './ui/Menu';
import { Panel } from './ui/Panel';
import { PropertiesPanel } from './PropertiesPanel';
import { ConfirmDialog, NameDialog } from './ui/Prompt';

type SceneDialog = { kind: 'add' | 'rename' | 'duplicate' | 'portrait' | 'remove' | 'transition'; scene?: SceneInfo } | null;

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
  const { state, actions } = useApp();
  const t = useT();
  const tr = state.transition;
  // Text being typed (null = show the host's value).
  const [draft, setDraft] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  if (!tr) return null;
  const ms = draft ?? String(tr.durationMs);
  const fixed = tr.types.find((x) => x.id === tr.type)?.fixed ?? false;
  const transitioning = !!state.scenes?.transitioning;
  const pending = state.scenes?.scenes.find((s) => s.id === state.scenes?.pendingSceneId);
  const n = Number(ms);
  const valid = Number.isInteger(n) && n >= tr.minDurationMs && n <= tr.maxDurationMs;
  const commit = () => {
    if (valid && n !== tr.durationMs) void actions.transitionSetDuration(n);
    setDraft(null);
  };
  return (
    <>
    {/* Outside the bar: the bar's select/input styles must not reach the form. */}
    {editing && <PropertiesPanel key={tr.type} sourceId="" transition onClose={() => setEditing(false)} />}
    <div className="transition-bar small" data-testid="transition-bar">
      <select
        aria-label={t('transition.type')}
        title={t('transition.type')}
        value={tr.type}
        disabled={transitioning}
        onChange={(e) => void actions.transitionSetType(e.target.value)}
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
      {tr.type !== 'cut_transition' && tr.type !== 'fade_transition' && (
        <IconButton icon="settings" label={t('transition.settings')} small disabled={transitioning} onClick={() => setEditing((on) => !on)} />
      )}
      {transitioning && <span className="transition-bar__state">{pending ? t('transition.pending', { name: pending.name }) : t('transition.running')}</span>}
    </div>
    </>
  );
}

export function ScenePanel() {
  const { state, actions, openFilters } = useApp();
  const t = useT();
  const scenes = state.scenes;
  const list = scenes?.scenes ?? [];
  const programId = scenes?.currentSceneId;
  // Studio mode (Phase 6.1): the list prepares the Preview scene; Program changes with the transition button.
  const studioOn = !!scenes?.studio?.enabled;
  const previewId = studioOn ? scenes?.studio?.previewSceneId : undefined;
  // A portrait scene being edited takes the selection: preview and source list show it.
  const portraitEdit = scenes?.editPortraitSceneId || undefined;
  const currentId = portraitEdit ?? (studioOn ? previewId : programId); // the scene the buttons and menus act on
  const current = list.find((s) => s.id === currentId);
  const [dialog, setDialog] = useState<SceneDialog>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; scene: SceneInfo } | null>(null);
  const ready = state.engineReady;

  const move = (s: SceneInfo, delta: number) => {
    const index = list.findIndex((x) => x.id === s.id) + delta;
    if (index >= 0 && index < list.length) void actions.sceneMove(s.id, index);
  };
  const menuItems = (s: SceneInfo): MenuItem[] => {
    const i = list.findIndex((x) => x.id === s.id);
    return [
      { label: t('scenes.rename'), onSelect: () => setDialog({ kind: 'rename', scene: s }) },
      { label: t('scenes.duplicate'), onSelect: () => setDialog({ kind: 'duplicate', scene: s }) },
      { label: t('sources.filters'), onSelect: () => openFilters(s.id) },
      ...(s.portrait ? [] : [{ label: t('scenes.transition'), onSelect: () => setDialog({ kind: 'transition', scene: s }) }]),
      ...(s.portrait
        ? []
        : [
            { label: t('scenes.portraitCreate'), onSelect: () => setDialog({ kind: 'portrait', scene: s }), separator: true },
            ...list
              .filter((p) => p.portrait)
              .map((p) => ({ label: t('scenes.portraitUse', { name: p.name }), checked: s.portraitSceneId === p.id, onSelect: () => void actions.sceneLinkPortrait(s.id, s.portraitSceneId === p.id ? '' : p.id) })),
          ]),
      { label: t('scenes.moveUp'), onSelect: () => move(s, -1), disabled: i <= 0, separator: true },
      { label: t('scenes.moveDown'), onSelect: () => move(s, 1), disabled: i >= list.length - 1 },
      { label: t('scenes.remove'), onSelect: () => setDialog({ kind: 'remove', scene: s }), disabled: list.length <= 1, separator: true },
      { label: t('scenes.add'), onSelect: () => setDialog({ kind: 'add' }) },
    ];
  };

  const panelTools = (
    <span className="panel-tools">
      <IconButton icon="plus" label={t('scenes.add')} small variant="default" disabled={!ready} onClick={() => setDialog({ kind: 'add' })} />
      <IconButton icon="chevron-up" label={t('scenes.moveUp')} small disabled={!ready || !current || list[0]?.id === currentId} onClick={() => current && move(current, -1)} />
      <IconButton
        icon="chevron-down"
        label={t('scenes.moveDown')}
        small
        disabled={!ready || !current || list[list.length - 1]?.id === currentId}
        onClick={() => current && move(current, 1)}
      />
      <IconButton
        icon="trash"
        label={t('scenes.remove')}
        small
        disabled={!ready || !current || list.length <= 1}
        onClick={() => current && setDialog({ kind: 'remove', scene: current })}
      />
    </span>
  );

  return (
    <Panel title={t('scenes.title')} className="area-scenes" actions={panelTools}>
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
                draggable
                onDragStart={(e) => e.dataTransfer.setData('application/x-onframe-scene', s.id)}
                onDragOver={(e) => e.dataTransfer.types.includes('application/x-onframe-scene') && e.preventDefault()}
                onDrop={(e) => {
                  const from = e.dataTransfer.getData('application/x-onframe-scene');
                  e.preventDefault();
                  if (from && from !== s.id) void actions.sceneMove(from, list.findIndex((x) => x.id === s.id));
                }}
                onClick={() => void (s.portrait ? actions.sceneEditPortrait(s.id) : actions.sceneSelect(s.id))}
                onDoubleClick={() => setDialog({ kind: 'rename', scene: s })}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ x: e.clientX, y: e.clientY, scene: s });
                }}
              >
                {s.name}
                {s.portrait && <span className="scene-badge scene-badge--portrait">{t('scenes.portraitBadge')}</span>}
                {studioOn && isProgram && <span className="scene-badge scene-badge--program">PGM</span>}
                {studioOn && isCurrent && <span className="scene-badge scene-badge--preview">PVW</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {portraitEdit && (
        <p className="small muted" data-testid="portrait-editing">
          {t('scenes.portraitEditing')}{' '}
          <button type="button" className="link" onClick={() => void actions.sceneEditPortrait('')}>
            {t('scenes.portraitDone')}
          </button>
        </p>
      )}
      <TransitionBar />
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.scene)} onClose={() => setMenu(null)} />}
      {dialog?.kind === 'add' && (
        <NameDialog
          title={t('scenes.addTitle')}
          initial={nextName((n) => t('scenes.defaultName', { n }), list.map((s) => s.name))}
          onSubmit={(name) => actions.sceneCreate(name)}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'rename' && dialog.scene && (
        <NameDialog
          title={t('scenes.renameTitle')}
          initial={dialog.scene.name}
          onSubmit={(name) => actions.sceneRename(dialog.scene?.id ?? '', name)}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'duplicate' && dialog.scene && (
        <NameDialog
          title={t('scenes.duplicateTitle')}
          initial={t('scenes.copyName', { name: dialog.scene.name })}
          hint={t('scenes.duplicateHint')}
          onSubmit={(name) => actions.sceneDuplicate(dialog.scene?.id ?? '', name)}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'portrait' && dialog.scene && (
        <NameDialog
          title={t('scenes.portraitCreate')}
          initial={t('scenes.portraitName', { name: dialog.scene.name })}
          hint={t('scenes.portraitHint')}
          onSubmit={(name) => actions.sceneCreatePortrait(dialog.scene?.id ?? '', name)}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'transition' && dialog.scene && (() => {
        const scene = list.find((x) => x.id === dialog.scene?.id) ?? dialog.scene;
        const types = (state.transition?.types ?? []).filter((x) => x.available);
        const ms = scene.transitionMs || 300;
        return (
          <Dialog title={t('scenes.transition')} actions={<Button onClick={() => setDialog(null)}>{t('common.close')}</Button>}>
            <div className="cfg" data-testid="scene-transition-dialog">
              <label className="cfg-field">
                <span className="cfg-field__label small muted">{t('scenes.transitionType', { name: scene.name })}</span>
                <select data-testid="scene-transition-type" value={scene.transition ?? ''} onChange={(e) => void actions.sceneSetTransition(scene.id, e.target.value, ms)}>
                  <option value="">{t('scenes.transitionDefault')}</option>
                  {types.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </select>
              </label>
              {scene.transition && (
                <label className="cfg-field">
                  <span className="cfg-field__label small muted">{t('item.duration')}</span>
                  <select data-testid="scene-transition-ms" value={ms} onChange={(e) => void actions.sceneSetTransition(scene.id, scene.transition ?? '', Number(e.target.value))}>
                    {[...new Set([150, 300, 500, 1000, 2000, ms])].sort((a, b) => a - b).map((v) => (
                      <option key={v} value={v}>
                        {v} ms
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          </Dialog>
        );
      })()}
      {dialog?.kind === 'remove' && dialog.scene && (
        <ConfirmDialog
          title={t('scenes.removeTitle')}
          confirmLabel={t('cfg.delete')}
          onConfirm={() => actions.sceneRemove(dialog.scene?.id ?? '')}
          onCancel={() => setDialog(null)}
        >
          <p>{t('scenes.removeBody', { name: dialog.scene.name })}</p>
          {dialog.scene.id === programId && <p className="small warning">{t('scenes.removeProgram')}</p>}
        </ConfirmDialog>
      )}
    </Panel>
  );
}
