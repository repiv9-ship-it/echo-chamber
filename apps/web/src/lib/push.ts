import { api } from './api';

/** Why push cannot work here, or null when it can. */
export function pushBlocker(): string | null {
  if (!window.isSecureContext) return 'Phone alerts need HTTPS. Open Echo Chamber through an https:// address (localhost on this computer also works).';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || typeof Notification === 'undefined') {
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
    return ios ? 'On iPhone, first add Echo Chamber to the Home Screen (Share → Add to Home Screen), then open it from there.' : 'This browser does not support push notifications.';
  }
  return null;
}

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (pushBlocker() && !('serviceWorker' in navigator && window.isSecureContext)) return null;
  try { return await navigator.serviceWorker.register('/sw.js', { scope: '/' }); } catch { return null; }
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushBlocker()) return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** Asks for permission, subscribes this browser/phone and registers it on the server for the signed-in user. */
export async function enablePush(): Promise<void> {
  const blocker = pushBlocker();
  if (blocker) throw new Error(blocker);
  const cfg = await api<{ enabled: boolean; publicKey: string | null }>('/api/push/config');
  if (!cfg.enabled || !cfg.publicKey) throw new Error('Push notifications are not configured on the server (VAPID keys missing).');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error(perm === 'denied' ? 'Notifications are blocked for this site. Allow them in the browser or phone settings.' : 'Notifications were not allowed.');
  const reg = (await registerServiceWorker()) ?? (await navigator.serviceWorker.ready);
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with another server key cannot receive our pushes: replace it.
  const key = keyBytes(cfg.publicKey);
  const sameKey = sub?.options.applicationServerKey && new Uint8Array(sub.options.applicationServerKey).every((b, i) => b === key[i]);
  if (sub && !sameKey) { await sub.unsubscribe(); sub = null; }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await api('/api/push/subscribe', { body: { subscription: sub.toJSON() } });
}

export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await api('/api/push/unsubscribe', { body: { endpoint: sub.endpoint } }).catch(() => {});
  await sub.unsubscribe();
}

export const testPush = () => api<{ sent: number }>('/api/push/test', { body: {} });
