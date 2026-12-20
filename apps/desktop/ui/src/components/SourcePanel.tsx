import { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '../app/context';
import { useT } from '../i18n';
import type { SceneItem } from '../protocol/types';
import { AddSourceDialog } from './AddSourceDialog';
import { DEV_SHOT_EVENT } from '../app/devEvents';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { ContextMenu, type MenuItem } from './ui/Menu';
import { Panel } from './ui/Panel';
import { ConfirmDialog, NameDialog } from './ui/Prompt';

type SourceDialog = { kind: 'add' } | { kind: 'rename' | 'remove' | 'copy'; item: SceneItem } | null;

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
  const [menu, setMenu] = useState<{ x: number; y: number; item: SceneItem } | null>(null);
  const ready = state.engineReady && !!src;
  const selected = items.find((i) => i.itemId === selectedId) ?? null; // gone after a scene change or removal
  const index = selected ? items.indexOf(selected) : -1;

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
  const menuItems = (it: SceneItem): MenuItem[] => {
    const i = items.indexOf(it);
    return [
      { label: t('sources.properties'), onSelect: () => editSource(it.sourceId), disabled: it.isScene },
      { label: t('sources.filters'), onSelect: () => openFilters(it.sourceId), disabled: it.isScene },
      { label: t('transform.edit'), onSelect: () => editTransform(sceneId, it.itemId) },
      { label: t('sources.rename'), onSelect: () => setDialog({ kind: 'rename', item: it }) },
      { label: t('sources.duplicateRef'), onSelect: () => void run('source.duplicate', { sceneId, itemId: it.itemId, independent: false }), separator: true },
      { label: t('sources.duplicateCopy'), onSelect: () => setDialog({ kind: 'copy', item: it }), disabled: it.isScene },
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
    ];
  };

  const actions = (
    <span className="panel-tools">
      <Button small title={t('sources.add')} aria-label={t('sources.add')} disabled={!ready} onClick={() => setDialog({ kind: 'add' })}>
        +
      </Button>
      <Button
        small
        title={t('sources.remove')}
        aria-label={t('sources.remove')}
        disabled={!ready || !selected}
        onClick={() => selected && setDialog({ kind: 'remove', item: selected })}
      >
        −
      </Button>
      <Button
        small
        title={t('sources.properties')}
        aria-label={t('sources.properties')}
        disabled={!ready || !selected || selected.isScene}
        onClick={() => selected && editSource(selected.sourceId)}
      >
        ⚙
      </Button>
      <Button small title={t('sources.moveUp')} aria-label={t('sources.moveUp')} disabled={!ready || index <= 0} onClick={() => selected && move(selected, index - 1)}>
        ▲
      </Button>
      <Button
        small
        title={t('sources.moveDown')}
        aria-label={t('sources.moveDown')}
        disabled={!ready || index < 0 || index >= items.length - 1}
        onClick={() => selected && move(selected, index + 1)}
      >
        ▼
      </Button>
    </span>
  );

  return (
    <Panel title={t('sources.title')} className="area-sources" actions={actions}>
      {ready && items.length === 0 && <p className="small muted">{t('sources.empty')}</p>}
      <ul className="list" data-testid="source-list">
        {items.map((it) => (
          <li
            key={it.itemId}
            className={`source${it.visible ? '' : ' source--hidden'}${it.itemId === selectedId ? ' source--selected' : ''}`}
            onClick={() => setSelectedId(it.itemId)}
            onDoubleClick={() => !it.isScene && editSource(it.sourceId)}
            onContextMenu={(e) => {
              e.preventDefault();
              setSelectedId(it.itemId);
              setMenu({ x: e.clientX, y: e.clientY, item: it });
            }}
          >
            <div className="source__text">
              <div className="source__name">{it.name}</div>
              <div className="source__type small muted">
                {it.isScene ? t('sources.nestedScene') : it.typeName}
                {it.hasAudio && !it.isScene && (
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
              </div>
            </div>
            <Button
              small
              aria-pressed={it.locked}
              title={`${it.locked ? t('sources.unlock') : t('sources.lock')} — ${t('sources.lockedHint')}`}
              aria-label={it.locked ? t('sources.unlock') : t('sources.lock')}
              onClick={(e) => {
                e.stopPropagation();
                void run('source.setLocked', { sceneId, itemId: it.itemId, locked: !it.locked });
              }}
            >
              {it.locked ? '🔒' : '🔓'}
            </Button>
            <Button
              small
              aria-pressed={it.visible}
              title={it.visible ? t('sources.hide') : t('sources.show')}
              onClick={(e) => {
                e.stopPropagation();
                void run('source.setVisible', { sceneId, itemId: it.itemId, visible: !it.visible });
              }}
            >
              {it.visible ? t('sources.visible') : t('sources.hidden')}
            </Button>
          </li>
        ))}
      </ul>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.item)} onClose={() => setMenu(null)} />}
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
      {dialog?.kind === 'remove' && (
        <ConfirmDialog
          title={t('sources.removeTitle')}
          confirmLabel={t('sources.remove')}
          onConfirm={() => run('source.remove', { sceneId, itemId: dialog.item.itemId })}
          onCancel={() => setDialog(null)}
        >
          <p>{t('sources.removeBody', { name: dialog.item.name })}</p>
          {!dialog.item.isScene && (
            <p className="small muted">{dialog.item.uses > 1 ? t('sources.removeShared', { n: dialog.item.uses }) : t('sources.removeLast')}</p>
          )}
        </ConfirmDialog>
      )}
    </Panel>
  );
}
