'use client';
import { useEffect } from 'react';

/**
 * Registers /sw.js (offline play, see src/lib/pwa/sw-template.js) in production builds, once the page has
 * loaded and the browser is idle so the precache download never competes with the page's own requests.
 * Development unregisters any worker a production build left on this origin.
 */
export function ServiceWorkerRegistration() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;

    if (process.env.NODE_ENV !== 'production') {
      navigator.serviceWorker
        .getRegistrations()
        .then((registrations) => Promise.all(registrations.map((r) => r.unregister())))
        .catch(() => {});
      return;
    }

    const register = () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((err: unknown) => {
        console.warn('[sw] registration failed; offline play is unavailable', err);
      });
    };
    let cancelPending: (() => void) | undefined;
    const whenIdle = () => {
      if (typeof window.requestIdleCallback === 'function') {
        const id = window.requestIdleCallback(register, { timeout: 5000 });
        cancelPending = () => window.cancelIdleCallback(id);
      } else {
        const id = window.setTimeout(register, 1000);
        cancelPending = () => window.clearTimeout(id);
      }
    };

    if (document.readyState === 'complete') whenIdle();
    else window.addEventListener('load', whenIdle, { once: true });
    return () => {
      window.removeEventListener('load', whenIdle);
      cancelPending?.();
    };
  }, []);

  return null;
}
