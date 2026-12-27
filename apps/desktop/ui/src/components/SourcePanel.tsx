import { useCallback, useEffect, useMemo, useState } from 'react';
import { MediaControls } from './MediaControls';
import { useApp } from '../app/context';
import { useT, type MessageKey } from '../i18n';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import type { SceneItem } from '../protocol/types';
import { AddSourceDialog } from './AddSourceDialog';
import { DEV_SHOT_EVENT } from '../app/devEvents';
import { Badge } from './ui/Badge';
import { IconButton } from './ui/IconButton';
import { ContextMenu, type MenuItem } from './ui/Menu';
import { Panel } from './ui/Panel';
import { ConfirmDialog, NameDialog } from './ui/Prompt';

type SourceDialog =
  | { kind: 'add' }
  | { kind: 'rename' | 'remove' | 'copy' | 'blend'; item: SceneItem; group?: SceneItem }
  | { kind: 'group'; ids: number[] }
  | null;

const DEINTERLACE = ['disable', 'discard', 'retro', 'blend', 'blend_2x', 'linear', 'linear_2x', 'yadif', 'yadif_2x'];
const ITEM_TRANSITIONS = ['fade_transition', 'slide_transition', 'swipe_transition', 'wipe_transition', 'fade_to_color_transition'] as const;
const LABEL_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray'] as const;
const BLEND = {
  mode: ['normal', 'additive', 'subtract', 'screen', 'multiply', 'lighten', 'darken'],
  method: ['default', 'srgb_off'],
  scaleFilter: ['disable', 'point', 'bicubic', 'bilinear', 'lanczos', 'area'],
} as const;

/**
 * Items of the program scene (top first, as libobs reports them). Every
 * action is a host command; the list re-renders from scene.changed /
 * source.changed events.
 */
export function SourcePanel() {
  const { bridge, state, run, editSource, editTransform, openFilters } = useApp();
  const t = useT();
  const src = state.sources;
  const items = useMemo(() => src?.items ?? [], [src]);
  const sceneId = src?.sceneId ?? '';
  // Selection is the preview editor's (host): the list and the preview show the same item.
  const selectedId = state.editor && state.editor.sceneId === sceneId ? state.editor.itemId : 0;
  const setSelectedId = useCallback(
    (itemId: number) => void bridge.request('editor.select', { sceneId, itemId }).catch(() => undefined),
    [bridge, sceneId],
  );
  const [dialog, setDialog] = useState<SourceDialog>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; item: SceneItem; group?: SceneItem } | null>(null);
  // Ctrl+click adds items to the selection (grouping, moving, deleting). The editor holds it, so the
  // preview outlines and drags the same items.
  const also = state.editor && state.editor.sceneId === sceneId ? state.editor.also : undefined;
  const extra = useMemo(() => (also ?? []).map((x) => x.itemId), [also]);
  const setExtra = useCallback(
    (next: number[] | ((now: number[]) => number[])) => {
      const list = typeof next === 'function' ? next(extra) : next;
      if (!list.length && !extra.length) return;
      void bridge.request('editor.select', { sceneId, itemId: selectedId, also: list.map((itemId) => ({ itemId })) }).catch(() => undefined);
    },
    [bridge, sceneId, selectedId, extra],
  );
  const ready = state.engineReady && !!src;
  const selected = items.find((i) => i.itemId === selectedId) ?? null; // gone after a scene change or removal
  const index = selected ? items.indexOf(selected) : -1;
  // Every picked item (Ctrl+click adds to the editor's selection); commands on several go in one undo step.
  const picked = items.filter((x) => x.itemId === selectedId || extra.includes(x.itemId)).map((x) => ({ itemId: x.itemId }));
  const removeMany = () => {
    setExtra([]);
    void run('source.removeMany', { sceneId, itemIds: picked });
  };
  const bulkItems = (it: SceneItem): MenuItem[] =>
    picked.length > 1 && picked.some((x) => x.itemId === it.itemId)
      ? [
          ...(['top', 'up', 'down', 'bottom'] as const).map((to, i) => ({
            label: t(`sources.many.${to}`, { n: picked.length }),
            onSelect: () => void run('source.moveMany', { sceneId, itemIds: picked, to }),
            separator: i === 0,
          })),
          { label: t('sources.many.remove', { n: picked.length }), onSelect: removeMany },
        ]
      : [];

  // Diagnostics (?shot=addSource|menu): open the state a capture script asks for.
  useEffect(() => {
    if (!(import.meta.env.DEV || import.meta.env.MODE === 'test-bundle')) return undefined; // diagnostics only
    const on = (e: Event) => {
      const shot = (e as CustomEvent<string>).detail;
      if (shot === 'addSource') setDialog({ kind: 'add' });
      const first = document.querySelector('[data-testid=source-list] li');
      if (shot === 'menu' && first && items[0]) {
        const r = first.getBoundingClientRect();
        setSelectedId(items[0].itemId);
        setMenu({ x: r.left + r.width / 2, y: r.top + r.height / 2, item: items[0] });
      }
    };
    window.addEventListener(DEV_SHOT_EVENT, on);
    return () => window.removeEventListener(DEV_SHOT_EVENT, on);
  }, [items, setSelectedId]);

  const move = (it: SceneItem, to: number) => {
    if (to >= 0 && to < items.length) void run('source.move', { sceneId, itemId: it.itemId, index: to });
  };
  const paste = (independent: boolean) => void run('source.paste', { sceneId, independent });
  const groups = items.filter((g) => g.isGroup);
  // The items that "group" would take: the Ctrl+click selection plus the given one.
  const groupable = (it: SceneItem) => [...new Set([it.itemId, ...extra, ...(selectedId ? [selectedId] : [])])].filter((id) => items.some((x) => x.itemId === id && !x.isGroup));

  // An item inside a group: its commands name the group as the scene.
  const childMenu = (it: SceneItem, group: SceneItem): MenuItem[] => {
    const inGroup = { sceneId: group.sourceId, itemId: it.itemId };
    return [
      { label: t('sources.properties'), onSelect: () => editSource(it.sourceId), disabled: it.isScene },
      { label: t('sources.filters'), onSelect: () => openFilters(it.sourceId) },
      { label: t('transform.edit'), onSelect: () => editTransform(group.sourceId, it.itemId) },
      { label: t('sources.rename'), onSelect: () => setDialog({ kind: 'rename', item: it, group }) },
      { label: t('sources.blend'), onSelect: () => setDialog({ kind: 'blend', item: it, group }) },
      { label: t('sources.copy'), onSelect: () => void run('source.copy', inGroup), separator: true },
      { label: it.visible ? t('sources.hide') : t('sources.show'), onSelect: () => void run('source.setVisible', { ...inGroup, visible: !it.visible }) },
      { label: t('sources.outOfGroup'), onSelect: () => void run('source.removeFromGroup', { sceneId, groupItemId: group.itemId, itemId: it.itemId }), separator: true },
      { label: t('sources.remove'), onSelect: () => setDialog({ kind: 'remove', item: it, group }) },
    ];
  };
  const menuItems = (it: SceneItem): MenuItem[] => {
    const i = items.indexOf(it);
    const at = { sceneId, itemId: it.itemId };
    return [
      { label: t('sources.properties'), onSelect: () => editSource(it.sourceId), disabled: it.isScene },
      { label: t('sources.filters'), onSelect: () => openFilters(it.sourceId) },
      { label: t('sources.screenshot'), onSelect: () => void run('screenshot.take', { source: it.name }) },
      ...(it.type === 'browser_source' ? [{ label: t('sources.interact'), onSelect: () => void run('projector.open', { type: 'interact', id: it.sourceId }) }] : []),
      { label: t('transform.edit'), onSelect: () => editTransform(sceneId, it.itemId) },
      { label: t('sources.rename'), onSelect: () => setDialog({ kind: 'rename', item: it }) },
      { label: t('sources.duplicateRef'), onSelect: () => void run('source.duplicate', { sceneId, itemId: it.itemId, independent: false }), separator: true },
      { label: t('sources.duplicateCopy'), onSelect: () => setDialog({ kind: 'copy', item: it }), disabled: it.isScene || it.isGroup },
      { label: t('sources.copy'), onSelect: () => void run('source.copy', at), separator: true },
      { label: t('sources.pasteRef'), onSelect: () => paste(false), disabled: !src?.canPaste },
      { label: t('sources.pasteCopy'), onSelect: () => paste(true), disabled: !src?.canPaste },
      { label: t('sources.pasteTransform'), onSelect: () => void run('source.pasteTransform', at), disabled: !src?.canPaste },
      { label: t('sources.copyFilters'), onSelect: () => void run('source.copyFilters', { sourceId: it.sourceId }), disabled: it.isScene || it.isGroup },
      { label: t('sources.pasteFilters'), onSelect: () => void run('source.pasteFilters', { sourceId: it.sourceId }), disabled: it.isScene || it.isGroup },
      { label: t('sources.blend'), onSelect: () => setDialog({ kind: 'blend', item: it }), separator: true },
      ...(it.isGroup
        ? [{ label: t('sources.ungroup'), onSelect: () => void run('source.ungroup', at) }]
        : [
            { label: t('sources.group'), onSelect: () => setDialog({ kind: 'group', ids: groupable(it) }) },
            ...groups.map((g) => ({ label: t('sources.intoGroup', { name: g.name }), onSelect: () => void run('source.moveToGroup', { sceneId, groupItemId: g.itemId, itemId: it.itemId }) })),
          ]),
      {
        label: it.visible ? t('sources.hide') : t('sources.show'),
        onSelect: () => void run('source.setVisible', { sceneId, itemId: it.itemId, visible: !it.visible }),
        separator: true,
      },
      { label: it.locked ? t('sources.unlock') : t('sources.lock'), onSelect: () => void run('source.setLocked', { sceneId, itemId: it.itemId, locked: !it.locked }) },
      { label: t('sources.moveTop'), onSelect: () => move(it, 0), disabled: i <= 0, separator: true },
      { label: t('sources.moveUp'), onSelect: () => move(it, i - 1), disabled: i <= 0 },
      { label: t('sources.moveDown'), onSelect: () => move(it, i + 1), disabled: i >= items.length - 1 },
      { label: t('sources.moveBottom'), onSelect: () => move(it, items.length - 1), disabled: i >= items.length - 1 },
      { label: t('sources.remove'), onSelect: () => setDialog({ kind: 'remove', item: it }), separator: true },
      ...bulkItems(it),
    ];
  };

  const actions = (
    <span className="panel-tools">
      <IconButton icon="plus" label={t('sources.add')} small variant="default" disabled={!ready} onClick={() => setDialog({ kind: 'add' })} />
      <IconButton icon="settings" label={t('sources.properties')} small disabled={!ready || !selected || selected.isScene} onClick={() => selected && editSource(selected.sourceId)} />
      <IconButton icon="chevron-up" label={t('sources.moveUp')} small disabled={!ready || index <= 0} onClick={() => selected && move(selected, index - 1)} />
      <IconButton
        icon="chevron-down"
        label={t('sources.moveDown')}
        small
        disabled={!ready || index < 0 || index >= items.length - 1}
        onClick={() => selected && move(selected, index + 1)}
      />
      <IconButton icon="trash" label={t('sources.remove')} small disabled={!ready || !selected} onClick={() => selected && setDialog({ kind: 'remove', item: selected })} />
    </span>
  );

  // Ctrl+C / Ctrl+V on the list: copy the selected item, paste another reference to it.
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Delete' && picked.length > 1) {
      e.preventDefault();
      removeMany(); // one undo step brings them back
      return;
    }
    if (!e.ctrlKey && !e.metaKey) return;
    if (e.key.toLowerCase() === 'c' && selected) void run('source.copy', { sceneId, itemId: selected.itemId });
    else if (e.key.toLowerCase() === 'v' && src?.canPaste) paste(false);
    else return;
    e.preventDefault();
  };

  const row = (it: SceneItem, group?: SceneItem) => {
    const where = group ? group.sourceId : sceneId;
    const marked = group
      ? state.editor?.sceneId === group.sourceId && state.editor.itemId === it.itemId
      : it.itemId === selectedId || extra.includes(it.itemId);
    // A group's item is selected in the group, so the preview shows its handles.
    const selectChild = () => void bridge.request('editor.select', { sceneId: where, itemId: it.itemId }).catch(() => undefined);
    return (
      <li
        key={`${where}:${it.itemId}`}
        className={`source${group ? ' source--child' : ''}${it.visible ? '' : ' source--hidden'}${marked ? ' source--selected' : ''}`}
        tabIndex={0}
        draggable={!group}
        onDragStart={(e) => e.dataTransfer.setData('application/x-onframe-item', String(it.itemId))}
        onDragOver={(e) => !group && e.dataTransfer.types.includes('application/x-onframe-item') && e.preventDefault()}
        onDrop={(e) => {
          const from = items.find((x) => String(x.itemId) === e.dataTransfer.getData('application/x-onframe-item'));
          e.preventDefault();
          if (from && !group && from.itemId !== it.itemId) move(from, items.indexOf(it));
        }}
        onClick={(e) => {
          if (group) {
            setExtra([]);
            selectChild();
            return;
          }
          if (e.ctrlKey && selectedId && it.itemId !== selectedId) {
            setExtra((x) => (x.includes(it.itemId) ? x.filter((y) => y !== it.itemId) : [...x, it.itemId]));
            return;
          }
          setExtra([]);
          setSelectedId(it.itemId);
        }}
        onDoubleClick={() => !it.isScene && !it.isGroup && editSource(it.sourceId)}
        onContextMenu={(e) => {
          e.preventDefault();
          if (group) selectChild();
          else if (!extra.includes(it.itemId) && it.itemId !== selectedId) {
            setExtra([]);
            setSelectedId(it.itemId);
          }
          setMenu({ x: e.clientX, y: e.clientY, item: it, group });
        }}
      >
        <div className="source__text">
          <span className="source__name">
            {it.color && <span className={`color-dot color-dot--${it.color}`} data-testid="color-dot" aria-label={t(`item.color.${it.color}` as MessageKey)} />}
            {it.name}
          </span>
          <span className="source__type small muted">
            {it.isGroup ? t('sources.isGroup') : it.isScene ? t('sources.nestedScene') : it.typeName}
            {it.hasAudio && !it.isScene && !it.isGroup && (
              <>
                {' '}
                <Badge>{t('sources.audioOnly')}</Badge>
              </>
            )}
            {it.uses > 1 && (
              <>
                {' '}
                <span title={t('sources.sharedHint', { n: it.uses })}>
                  <Badge>{t('sources.shared', { n: it.uses })}</Badge>
                </span>
              </>
            )}
          </span>
        </div>
        <IconButton
          icon={it.locked ? 'lock' : 'unlock'}
          label={`${it.locked ? t('sources.unlock') : t('sources.lock')} — ${t('sources.lockedHint')}`}
          small
          active={it.locked}
          onClick={(e) => {
            e.stopPropagation();
            void run('source.setLocked', { sceneId: where, itemId: it.itemId, locked: !it.locked });
          }}
        />
        <IconButton
          icon={it.visible ? 'eye' : 'eye-off'}
          label={it.visible ? t('sources.hide') : t('sources.show')}
          small
          active={it.visible}
          onClick={(e) => {
            e.stopPropagation();
            void run('source.setVisible', { sceneId: where, itemId: it.itemId, visible: !it.visible });
          }}
        />
      </li>
    );
  };

  return (
    <Panel title={t('sources.title')} className="area-sources" actions={actions}>
      {ready && selected && !selected.isScene && <MediaControls key={selected.sourceId} sourceId={selected.sourceId} />}
      {ready && items.length === 0 && <p className="small muted">{t('sources.empty')}</p>}
      <ul className="list" data-testid="source-list" onKeyDown={keys}>
        {items.flatMap((it) => [row(it), ...(it.children ?? []).map((child) => row(child, it))])}
      </ul>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.group ? childMenu(menu.item, menu.group) : menuItems(menu.item)} onClose={() => setMenu(null)} />}
      {dialog?.kind === 'add' && (
        <AddSourceDialog
          sceneId={sceneId}
          onClose={() => setDialog(null)}
          onCreated={(sourceId, itemId) => {
            setSelectedId(itemId);
            editSource(sourceId, { sceneId, itemId });
          }}
          onAdded={(itemId) => setSelectedId(itemId)}
        />
      )}
      {dialog?.kind === 'rename' && (
        <NameDialog
          title={t('sources.renameTitle')}
          initial={dialog.item.name}
          onSubmit={(name) => run(dialog.item.isScene ? 'scene.rename' : 'source.rename', dialog.item.isScene ? { sceneId: dialog.item.sourceId, name } : { sourceId: dialog.item.sourceId, name })}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'copy' && (
        <NameDialog
          title={t('sources.duplicateCopy')}
          initial={t('sources.copyName', { name: dialog.item.name })}
          onSubmit={(name) => run('source.duplicate', { sceneId, itemId: dialog.item.itemId, independent: true, name })}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'group' && (
        <NameDialog
          title={t('sources.group')}
          initial={t('sources.groupName')}
          onSubmit={(name) => {
            setExtra([]);
            return run('source.group', { sceneId, itemIds: dialog.ids.map((itemId) => ({ itemId })), name });
          }}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'blend' && (() => {
        // Current values from the list, so the dialog follows what libobs reports.
        const list = dialog.group ? (items.find((g) => g.itemId === dialog.group?.itemId)?.children ?? []) : items;
        const it = list.find((x) => x.itemId === dialog.item.itemId) ?? dialog.item;
        const where = dialog.group?.sourceId ?? sceneId;
        const value = { mode: it.blendMode, method: it.blendMethod, scaleFilter: it.scaleFilter };
        return (
          <Dialog title={t('sources.blend')} actions={<Button onClick={() => setDialog(null)}>{t('common.close')}</Button>}>
            <div className="cfg" data-testid="blend-dialog">
              {(Object.keys(BLEND) as (keyof typeof BLEND)[]).map((key) => (
                <label className="cfg-field" key={key}>
                  <span className="cfg-field__label small muted">{t(`blend.${key}` as MessageKey)}</span>
                  <select data-testid={`blend-${key}`} value={value[key]} onChange={(e) => void run('source.setBlend', { sceneId: where, itemId: it.itemId, [key]: e.target.value })}>
                    {BLEND[key].map((v) => (
                      <option key={v} value={v}>
                        {t(`blend.${key}.${v}` as MessageKey)}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              {(['showTransition', 'hideTransition'] as const).map((key) => (
                <label className="cfg-field" key={key}>
                  <span className="cfg-field__label small muted">{t(`item.${key}`)}</span>
                  <select data-testid={`item-${key}`} value={it[key] ?? ''} onChange={(e) => void run('source.setItemExtras', { sceneId: where, itemId: it.itemId, [key]: e.target.value })}>
                    <option value="">{t('item.none')}</option>
                    {ITEM_TRANSITIONS.map((v) => (
                      <option key={v} value={v}>
                        {t(`item.transition.${v}`)}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              {(it.showTransition || it.hideTransition) && (
                <label className="cfg-field">
                  <span className="cfg-field__label small muted">{t('item.duration')}</span>
                  <select value={it.transitionMs} onChange={(e) => void run('source.setItemExtras', { sceneId: where, itemId: it.itemId, durationMs: Number(e.target.value) })}>
                    {[...new Set([150, 300, 500, 1000, 2000, it.transitionMs ?? 300])].sort((a, b) => a - b).map((v) => (
                      <option key={v} value={v}>
                        {v} ms
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="cfg-field">
                <span className="cfg-field__label small muted">{t('item.color')}</span>
                <select data-testid="item-color" value={it.color ?? ''} onChange={(e) => void run('source.setItemExtras', { sceneId: where, itemId: it.itemId, color: e.target.value })}>
                  <option value="">{t('item.none')}</option>
                  {LABEL_COLORS.map((v) => (
                    <option key={v} value={v}>
                      {t(`item.color.${v}`)}
                    </option>
                  ))}
                </select>
              </label>
              {it.deinterlaceMode !== undefined && (
                <>
                  <label className="cfg-field">
                    <span className="cfg-field__label small muted">{t('deinterlace.mode')}</span>
                    <select data-testid="deinterlace-mode" value={it.deinterlaceMode} onChange={(e) => void run('source.setDeinterlace', { sourceId: it.sourceId, mode: e.target.value })}>
                      {DEINTERLACE.map((v) => (
                        <option key={v} value={v}>
                          {v === 'disable' ? t('deinterlace.off') : v.replace('_2x', ' 2x')}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="cfg-field">
                    <span className="cfg-field__label small muted">{t('deinterlace.order')}</span>
                    <select value={it.deinterlaceFieldOrder} disabled={it.deinterlaceMode === 'disable'} onChange={(e) => void run('source.setDeinterlace', { sourceId: it.sourceId, fieldOrder: e.target.value })}>
                      <option value="top">{t('deinterlace.top')}</option>
                      <option value="bottom">{t('deinterlace.bottom')}</option>
                    </select>
                  </label>
                </>
              )}
            </div>
          </Dialog>
        );
      })()}
      {dialog?.kind === 'remove' && (
        <ConfirmDialog
          title={t('sources.removeTitle')}
          confirmLabel={t('sources.remove')}
          onConfirm={() => run('source.remove', { sceneId: dialog.group?.sourceId ?? sceneId, itemId: dialog.item.itemId })}
          onCancel={() => setDialog(null)}
        >
          <p>{t('sources.removeBody', { name: dialog.item.name })}</p>
          {!dialog.item.isScene && !dialog.item.isGroup && (
            <p className="small muted">{dialog.item.uses > 1 ? t('sources.removeShared', { n: dialog.item.uses }) : t('sources.removeLast')}</p>
          )}
        </ConfirmDialog>
      )}
    </Panel>
  );
}
