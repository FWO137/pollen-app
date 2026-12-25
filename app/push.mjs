import { state, currentLoc } from './state.mjs';

// ─── Push notifications ──────────────────────────────────────────────────────
// iOS Safari only allows push subscriptions for a web app installed via
// "Zum Home-Bildschirm hinzufügen" (iOS 16.4+) — a regular Safari tab
// can't subscribe at all, no matter what this code does. That's an Apple
// platform requirement, not something to work around.
const VAPID_PUBLIC_KEY = 'BOrOc0iPPwoppCC1s1t1wwTMhEAAI1d438MmU62wggBF-Q5TeMRslw6coZWnT6NZfhc9yNCU6Esl9wLEwyRFASU';

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

function isStandalone() {
  return window.navigator.standalone === true
    || window.matchMedia('(display-mode: standalone)').matches;
}

function pushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

// Skips the POST when the location, its name and the allergen filter
// haven't changed since the last successful write this page-load.
let lastPushSyncKey = '';
let pushQueue = Promise.resolve();
let pushToggleActive = false;

function queuePush(task) {
  const next = pushQueue.then(task);
  pushQueue = next.catch(() => {});
  return next;
}

function locationSyncKey() {
  // Don't overwrite a saved subscription with the default city while
  // the initial geolocation lookup is still outstanding.
  if (!state.customCoords && state.locationSource !== 'manual' && !state.data) return '';
  const loc = currentLoc();
  if (!loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lon)) return '';
  const name = document.getElementById('locationName')?.textContent ?? '';
  const allergens = state.allergens ? state.allergens.join(',') : '*';
  return `${loc.lat.toFixed(2)},${loc.lon.toFixed(2)}|${loc.dwd ?? ''}|${loc.lgl ?? ''}|${name}|${allergens}`;
}

async function pushRequest(action, payload) {
  // Reuse the exact captured payload for a CAS conflict, not a newer
  // location accidentally labelled with the old request's success.
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch('/.netlify/functions/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 409 && attempt === 0) continue;
    if (!res.ok) throw new Error(action + ' ' + res.status);
    return res.json();
  }
}

async function postSubscription(sub) {
  const key = locationSyncKey();
  if (!key) throw new Error('location not ready');
  const syncKey = sub.endpoint + '|' + key;
  if (syncKey === lastPushSyncKey) return { ok: true };
  const result = await pushRequest('subscribe', {
    subscription: sub.toJSON(),
    location: currentLoc(),
    locationName: document.getElementById('locationName').textContent,
    allergens: state.allergens,
  });
  lastPushSyncKey = syncKey;
  return result;
}

// Serialise location changes, filter changes and the enable/disable
// operation. A late response can never undo a newer queued update.
export async function syncPushSubscription() {
  if (!pushSupported() || !isStandalone() || pushToggleActive || !locationSyncKey()) return;
  try {
    await queuePush(async () => {
      if (pushToggleActive || !locationSyncKey()) return;
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) await postSubscription(sub);
    });
  } catch (err) {
    console.error('push resubscribe failed', err);
    const status = document.getElementById('pushStatus');
    if (status) status.textContent = 'Benachrichtigungen konnten nicht synchronisiert werden. Beim nächsten Start erneut versuchen.';
  }
}

export async function initNotifyUI() {
  window.addEventListener('online', syncPushSubscription);
  const section = document.getElementById('notifySection');
  if (!section) return;

  if (!pushSupported()) {
    section.innerHTML = '<span class="notify-hint">Benachrichtigungen: von diesem Browser nicht unterstützt.</span>';
    return;
  }
  if (!isStandalone()) {
    section.innerHTML = '<span class="notify-hint">Für Benachrichtigungen: Zum Home-Bildschirm hinzufügen und von dort öffnen.</span>';
    return;
  }

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'theme-toggle';
  const status = document.createElement('span');
  status.id = 'pushStatus';
  status.className = 'notify-hint';
  status.setAttribute('role', 'status');
  section.replaceChildren(btn, status);

  async function refreshLabel() {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    btn.textContent = sub ? 'Benachrichtigungen deaktivieren' : 'Benachrichtigungen aktivieren';
    return sub;
  }

  btn.disabled = true;
  try { await refreshLabel(); }
  catch {
    status.textContent = 'Benachrichtigungen sind derzeit nicht verfügbar.';
    return;
  }
  btn.disabled = false;

  btn.addEventListener('click', async () => {
    btn.disabled = true;
    pushToggleActive = true;
    status.textContent = '';
    try {
      // Request permission in the click handler, before awaiting queue
      // or service-worker work (Safari requires a user gesture).
      const permission = Notification.permission === 'default'
        ? await Notification.requestPermission() : Notification.permission;
      await queuePush(async () => {
        const reg = await navigator.serviceWorker.ready;
        const currentSub = await reg.pushManager.getSubscription();
        if (currentSub) {
          const subscription = currentSub.toJSON();
          // Always revoke locally, even when the server is offline.
          const revoked = await currentSub.unsubscribe();
          if (!revoked && await reg.pushManager.getSubscription()) throw new Error('unsubscribe failed');
          lastPushSyncKey = '';
          try { await pushRequest('unsubscribe', { subscription }); }
          catch {
            status.textContent = 'Auf diesem Gerät deaktiviert. Der Server konnte nicht erreicht werden; das alte Abo wird beim nächsten abgelehnten Push bereinigt.';
          }
        } else {
          if (permission !== 'granted') {
            status.textContent = 'Bitte erlaube Benachrichtigungen in den Geräteeinstellungen.';
            return;
          }
          if (!locationSyncKey()) {
            status.textContent = 'Bitte wähle zuerst einen Standort.';
            return;
          }
          const sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
          });
          try {
            const result = await postSubscription(sub);
            if (result.confirmation === 'unconfirmed') status.textContent = 'Abo gespeichert; Testbenachrichtigung konnte nicht bestätigt werden.';
          } catch (err) {
            await sub.unsubscribe().catch(() => {});
            lastPushSyncKey = '';
            throw err;
          }
        }
      });
    } catch {
      status.textContent = 'Benachrichtigungen konnten nicht geändert werden. Bitte erneut versuchen.';
    } finally {
      pushToggleActive = false;
      try { await refreshLabel(); }
      catch { status.textContent = 'Benachrichtigungsstatus konnte nicht ermittelt werden.'; }
      btn.disabled = false;
      syncPushSubscription();
    }
  });
}
