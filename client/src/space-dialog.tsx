import { useEffect, useRef, useState } from 'react';
import { LockKeyhole, X } from 'lucide-react';
import type { SpaceRecord } from '../../shared/contracts';
import { api, json } from './api';
import { describeError, Notice } from './ui';
import { Button } from './ui/button';

export type Edit = 'new' | 'rename' | 'remove';

export function SpaceDialog({ mode, space, close, saved }: {
  mode: Edit; space?: SpaceRecord; close: () => void; saved: (id?: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(mode === 'new' ? '' : space?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const remove = mode === 'remove';
  const title = remove ? 'Delete space' : mode === 'new' ? 'Create space' : 'Rename space';
  useEffect(() => { dialog.current?.showModal(); dialog.current?.querySelector('input')?.select(); }, []);
  return <dialog className="space-dialog" ref={dialog} aria-labelledby="space-dialog-title" onClose={close}
    onCancel={event => { if (busy) event.preventDefault(); }}>
    <form onSubmit={async event => {
      event.preventDefault();
      if (busy || !name.trim()) return;
      setBusy(true);
      try {
        const path = '/spaces/' + space?._id;
        if (remove) { await api(path, { method: 'DELETE' }); saved(); }
        else {
          const result = await api<SpaceRecord>(mode === 'new' ? '/spaces' : path, json({ name }, mode === 'new' ? 'POST' : 'PATCH'));
          saved(result._id);
        }
      } catch (error) { setError(describeError(error)); setBusy(false); }
    }}>
      <div className="space-row"><h2 id="space-dialog-title">{title}</h2>
        <Button variant="ghost" size="icon" onClick={close} disabled={busy} aria-label="Close"><X/></Button></div>
      {remove ? <p>Delete “{name}”? Only empty spaces can be deleted. This cannot be undone.</p>
        : <label>Space name<input autoFocus value={name} onChange={event => setName(event.target.value)}
          maxLength={64} required placeholder="e.g. Cloud infrastructure" /></label>}
      {!remove && <p><LockKeyhole size={14}/> Only you can access this space.</p>}
      <Notice error text={error}/>
      <div className="space-submit"><Button variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
        <Button variant={remove ? 'danger' : 'default'} type="submit" disabled={busy || !name.trim()}>{title}</Button></div>
    </form>
  </dialog>;
}
