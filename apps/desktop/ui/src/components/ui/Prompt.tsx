import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '../../i18n';
import { Button } from './Button';
import { Dialog } from './Dialog';

/** Asks for a name (rename, new scene). Enter confirms, Escape cancels. */
export function NameDialog({
  title,
  initial,
  hint,
  onSubmit,
  onCancel,
}: {
  title: ReactNode;
  initial: string;
  hint?: ReactNode;
  /** Resolves true when the host accepted (the dialog then closes). */
  onSubmit: (name: string) => Promise<boolean>;
  onCancel: () => void;
}) {
  const t = useT();
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.select();
  }, []);
  const valid = name.trim().length > 0 && [...name.trim()].length <= 64;
  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    const ok = await onSubmit(name.trim());
    setBusy(false);
    if (ok) onCancel();
  };
  return (
    <Dialog
      title={title}
      actions={
        <>
          <Button onClick={onCancel}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!valid || busy} onClick={() => void submit()}>
            {t('common.ok')}
          </Button>
        </>
      }
    >
      <input
        ref={ref}
        className="ui-input ui-input--wide"
        value={name}
        maxLength={64}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void submit();
          if (e.key === 'Escape') onCancel();
        }}
        aria-label={typeof title === 'string' ? title : undefined}
      />
      {hint && <p className="small muted">{hint}</p>}
    </Dialog>
  );
}

/** Yes/no question for destructive actions. */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  title: ReactNode;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => Promise<boolean>;
  onCancel: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      title={title}
      actions={
        <>
          <Button onClick={onCancel}>{t('common.cancel')}</Button>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onConfirm().then((ok) => {
                setBusy(false);
                if (ok) onCancel();
              });
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}
