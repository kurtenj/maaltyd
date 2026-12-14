'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/**
 * Registers public/sw.js (production only) and refreshes the page's data when the service
 * worker reports that it served a saved copy and has since fetched a fresh one.
 *
 * The ?v=<build> query makes each deploy install a new worker, which drops pages cached
 * by older builds.
 */
export default function ServiceWorkerRegistrar() {
  const router = useRouter();

  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;

    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === 'maaltyd:page-updated') router.refresh();
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    // Deliver any message the worker sent before this listener existed
    navigator.serviceWorker.startMessages();

    navigator.serviceWorker
      .register(`/sw.js?v=${process.env.NEXT_PUBLIC_BUILD_ID}`, { scope: '/', updateViaCache: 'none' })
      .catch(() => undefined); // the app works the same without it

    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [router]);

  return null;
}
