// What this browser says about itself, for lib/push.ts and lib/notify.ts to judge.
import { notifyState } from '../../lib/notify.ts';
import type { NotifyState } from '../../lib/notify.ts';
import type { DeviceFacts } from '../../lib/push.ts';

export function readDeviceFacts(): DeviceFacts {
  return {
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
    secure: window.isSecureContext,
    // Safari's own flag for "opened from the Home Screen", and the standard one
    standalone: (navigator as Navigator & { standalone?: boolean }).standalone === true || window.matchMedia('(display-mode: standalone)').matches,
    hasServiceWorker: 'serviceWorker' in navigator,
    hasPushManager: 'PushManager' in window,
    hasNotification: 'Notification' in window,
  };
}

/** May this page show browser notifications right now? */
export function readNotifyState(): NotifyState {
  const has = 'Notification' in window;
  return notifyState({ hasNotification: has, secure: window.isSecureContext, permission: has ? Notification.permission : null, android: /Android/.test(navigator.userAgent) });
}
