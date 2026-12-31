import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, HelpCircle, X } from 'lucide-react';
import { Button } from './ui/button';

export interface ConfirmOptions {
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'default';
}

interface PendingConfirm extends ConfirmOptions {
  resolve: (accepted: boolean) => void;
}

type Listener = (next: PendingConfirm | null) => void;
let current: PendingConfirm | null = null;
const listeners = new Set<Listener>();

function emit(next: PendingConfirm | null) {
  current = next;
  for (const listener of listeners) listener(next);
}

/**
 * Promise-based custom confirmation dialog replacing native window.confirm().
 * Always resolves (never rejects); clicking Cancel, Escape, backdrop, or opening
 * a newer dialog resolves the previous promise to false.
 */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  if (current) {
    const previous = current;
    emit(null);
    previous.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    emit({ ...options, resolve });
  });
}

function settle(accepted: boolean) {
  if (!current) return;
  const active = current;
  emit(null);
  active.resolve(accepted);
}

export function ConfirmDialogHost() {
  const [state, setState] = useState<PendingConfirm | null>(current);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    listeners.add(setState);
    return () => {
      listeners.delete(setState);
    };
  }, []);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (state) {
      if (!dialog.open) dialog.showModal();
      // For destructive confirmations, focus Cancel first so an accidental Enter never deletes data.
      const focusTarget = state.tone === 'danger' ? cancelRef.current : confirmRef.current;
      focusTarget?.focus({ preventScroll: true });
    } else if (dialog.open) {
      dialog.close();
    }
  }, [state]);

  if (!state) return null;

  const isDanger = state.tone === 'danger';
  const confirmLabel = state.confirmLabel ?? (isDanger ? 'Delete' : 'Confirm');
  const cancelLabel = state.cancelLabel ?? 'Cancel';

  return (
    <dialog
      ref={dialogRef}
      className={`confirm-dialog ${isDanger ? 'confirm-dialog-danger' : ''}`}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="im-confirm-title"
      aria-describedby={state.description ? 'im-confirm-desc' : undefined}
      onCancel={(event) => {
        event.preventDefault();
        settle(false);
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) settle(false);
      }}
    >
      <div className="confirm-dialog-card">
        <div className="confirm-dialog-header">
          <span className={`confirm-dialog-icon ${isDanger ? 'is-danger' : ''}`} aria-hidden="true">
            {isDanger ? <AlertTriangle size={18} strokeWidth={2} /> : <HelpCircle size={18} strokeWidth={2} />}
          </span>
          <div className="confirm-dialog-copy">
            <h2 id="im-confirm-title">{state.title}</h2>
            {state.description && <p id="im-confirm-desc">{state.description}</p>}
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="confirm-dialog-close"
            aria-label="Close confirmation"
            onClick={() => settle(false)}
          >
            <X size={16} />
          </Button>
        </div>
        <div className="confirm-dialog-actions">
          <Button ref={cancelRef} variant="outline" onClick={() => settle(false)}>
            {cancelLabel}
          </Button>
          <Button
            ref={confirmRef}
            variant={isDanger ? 'danger' : 'default'}
            className={isDanger ? 'confirm-dialog-btn-danger' : undefined}
            onClick={() => settle(true)}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
