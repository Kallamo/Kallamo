import React, { useEffect, useRef, useState } from 'react';
import Button from '../../components/ui/Button';

/**
 * Holds a form's leave guard: `guard(fn)` runs fn only while nothing is unsaved,
 * otherwise it asks the bar to flash.
 */
export function useLeaveGuard(dirty) {
  const [flashKey, setFlashKey] = useState(0);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const guard = fn => (...args) => {
    if (dirtyRef.current) {
      setFlashKey(key => key + 1);
      return false;
    }
    fn?.(...args);
    return true;
  };
  return { guard, flashKey, dirtyRef };
}

/**
 * Floating bar for a form that waits for Save. Sits over the page it belongs to.
 * `subject` names what is unsaved; `blockedReason` says why Save cannot run yet, so the
 * button never fails on a click the bar could have explained.
 */
export default function UnsavedChangesBar({ open, flashKey, error, saving, ready, subject = '', blockedReason = '', onReset, onSave, saveTour }) {
  const [flashing, setFlashing] = useState(false);

  useEffect(() => {
    if (!flashKey) return undefined;
    setFlashing(true);
    const timer = setTimeout(() => setFlashing(false), 1300);
    return () => clearTimeout(timer);
  }, [flashKey]);

  if (!open) return null;
  const blocked = !ready && Boolean(blockedReason);
  const title = error ? 'Not saved' : flashing ? 'Save or reset first' : saving ? 'Saving…' : 'Unsaved changes';
  const detail = error
    || (flashing ? (subject ? `Your changes to ${subject} are not saved yet.` : 'Your changes are not saved yet.') : '')
    || (blocked ? blockedReason : subject);
  return (
    <div
      key={flashKey}
      role="region"
      aria-label="Unsaved changes"
      data-ready={ready ? 'true' : 'false'}
      className={`absolute bottom-6 left-1/2 z-30 flex w-[min(36rem,calc(100%-3rem))] -translate-x-1/2 items-center gap-3 rounded-card border bg-surface-panel/95 py-2 pl-4 pr-2 shadow-overlay backdrop-blur-md animate-in slide-in-from-bottom duration-200 ${error ? 'border-status-danger/40' : 'border-border-default'} ${flashing ? 'unsaved-flash' : ''}`}
    >
      <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${error || flashing ? 'bg-status-danger' : 'bg-status-warning'} ${saving ? 'animate-pulse' : ''}`} />
      <span role={error ? 'alert' : 'status'} className="min-w-0 flex-1">
        <span className={`block truncate text-sm font-semibold ${error || flashing ? 'text-status-danger' : 'text-text-primary'}`}>{title}</span>
        {detail && <span className={`block truncate text-xs ${blocked && !error && !flashing ? 'text-text-secondary' : 'text-text-muted'}`}>{detail}</span>}
      </span>
      <Button variant="subtle" size="sm" onClick={onReset} disabled={saving}>Reset</Button>
      <Button size="sm" data-tour={saveTour} loading={saving} disabled={blocked && !error} onClick={onSave}>{error ? 'Try again' : 'Save'}</Button>
    </div>
  );
}
