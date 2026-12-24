type SWStatus = 'pending' | 'registered' | 'update-available' | 'error';
type StatusCallback = (status: SWStatus) => void;

let waitingWorker: ServiceWorker | null = null;

export function registerServiceWorker(onStatus?: StatusCallback): void {
  if (!('serviceWorker' in navigator)) {
    onStatus?.('error');
    return;
  }

  const offerUpdate = (worker: ServiceWorker) => {
    waitingWorker = worker;
    onStatus?.('update-available');
  };

  const register = () => {
    navigator.serviceWorker
      .register('/sw.js')
      .then((registration) => {
        onStatus?.('registered');

        if (registration.waiting !== null && navigator.serviceWorker.controller !== null) {
          offerUpdate(registration.waiting);
        }

        registration.addEventListener('updatefound', () => {
          const newWorker = registration.installing;
          if (newWorker === null) return;

          newWorker.addEventListener('statechange', () => {
            if (newWorker.state === 'installed' && navigator.serviceWorker.controller !== null) {
              offerUpdate(newWorker);
            }
          });
        });
      })
      .catch(() => {
        onStatus?.('error');
      });
  };

  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

/**
 * Switch to the new version. The page reloads only here, when the person asks for it,
 * never by itself: a reload would cut off whatever they are playing.
 */
export function skipWaiting(): void {
  if (waitingWorker === null) return;
  navigator.serviceWorker.addEventListener(
    'controllerchange',
    () => {
      window.location.reload();
    },
    { once: true },
  );
  waitingWorker.postMessage({ type: 'SKIP_WAITING' });
}
