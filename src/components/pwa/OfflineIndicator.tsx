'use client';
import { useSyncExternalStore } from 'react';

function subscribe(onChange: () => void): () => void {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

const isOnline = () => navigator.onLine;
const assumeOnline = () => true;

/**
 * Small pill shown while the browser reports no network. Battles run entirely in the browser, so play
 * continues; pages saved by the service worker keep loading. The live region stays mounted so screen
 * readers announce the change.
 */
export function OfflineIndicator() {
  const online = useSyncExternalStore(subscribe, isOnline, assumeOnline);
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-4">
      {online ? null : (
        <span className="flex items-center gap-2 rounded-full border-2 border-border bg-surface-2 px-3 py-1.5 text-xs font-extrabold text-text shadow-ds">
          <span aria-hidden className="size-2 rounded-full bg-yellow" />
          Offline · battles still work
        </span>
      )}
    </div>
  );
}
