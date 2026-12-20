import { useRef, type KeyboardEvent, type ReactNode } from 'react';

export interface TabItem {
  id: string;
  label: ReactNode;
  disabled?: boolean;
}

/**
 * Tab strip (WAI-ARIA tabs: arrow keys move, Home/End jump). Renders only the
 * strip; the caller shows the panel for `value` (role=tabpanel, id `${idBase}-panel`).
 */
export function Tabs({ items, value, onChange, idBase, label }: { items: TabItem[]; value: string; onChange: (id: string) => void; idBase: string; label: string }) {
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const enabled = items.filter((i) => !i.disabled);
  const onKey = (e: KeyboardEvent) => {
    const i = enabled.findIndex((x) => x.id === value);
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % enabled.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + enabled.length) % enabled.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = enabled.length - 1;
    if (next < 0 || enabled.length === 0) return;
    e.preventDefault();
    const id = enabled[next].id;
    onChange(id);
    refs.current.get(id)?.focus();
  };
  return (
    <div className="ui-tabs" role="tablist" aria-label={label} onKeyDown={onKey}>
      {items.map((it) => (
        <button
          key={it.id}
          ref={(el) => {
            if (el) refs.current.set(it.id, el);
            else refs.current.delete(it.id);
          }}
          type="button"
          role="tab"
          id={`${idBase}-tab-${it.id}`}
          aria-selected={it.id === value}
          aria-controls={`${idBase}-panel`}
          tabIndex={it.id === value ? 0 : -1}
          disabled={it.disabled}
          className="ui-tabs__tab"
          onClick={() => onChange(it.id)}
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}
