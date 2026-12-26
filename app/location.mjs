import { LOCATIONS, nearestLocation, SNAP_MAX_KM } from './logic.mjs';
import { state } from './state.mjs';
import { reverseGeocode } from './api.mjs';
import { loadData } from './forecast.mjs';
import { syncPushSubscription } from './push.mjs';
import { saveCache } from './storage.mjs';
import { render } from './ui/forecast.mjs';
import { announce, showLoading } from './ui/status.mjs';

// ─── Location picker ─────────────────────────────────────────────────────────
function showLocationPicker(permissionDenied, debugInfo) {
  document.getElementById('locationName').textContent = 'Standort wählen';
  document.getElementById('summary').style.display = 'none';
  document.getElementById('forecastBlock').hidden = true;
  document.getElementById('symptomSection').style.display = 'none';
  document.getElementById('glowRing').className = 'glow-ring';
  document.getElementById('trendSection').replaceChildren();

  const DE_KEYS = ['pfarrkirchen','munich','nuremberg','augsburg','ingolstadt','regensburg','stuttgart','freiburg','ulm','constance'];
  const AT_KEYS = ['vienna','salzburg','innsbruck','graz','linz','klagenfurt','bregenz'];
  const pills = keys => keys.map(k =>
    `<button class="picker-pill" data-key="${k}">${LOCATIONS[k].name}</button>`
  ).join('');

  const retryRow = permissionDenied ? '' : `
    <button class="picker-retry" id="retryGeoBtn">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
           stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/>
        <circle cx="12" cy="10" r="3"/>
      </svg>
      Standort erneut ermitteln
    </button>`;

  const hint = permissionDenied
    ? '<strong>Standortzugriff nicht erlaubt</strong>In Safari: Adressleiste → <b>AA</b> → Website-Einstellungen → Standort → <b>Erlauben</b>. Danach diese Seite neu laden.'
    : '<strong>Standort nicht ermittelbar</strong>Prüfe unter Einstellungen → Datenschutz &amp; Sicherheit → Ortungsdienste, dass die Ortungsdienste sowie der Zugriff für Safari aktiviert sind. Oder wähle einen Ort:';

  const debugRow = debugInfo
    ? `<p class="picker-debug"></p>`
    : '';

  document.getElementById('content').innerHTML = `
    <div class="location-picker">
      <p class="picker-hint">${hint}</p>
      ${debugRow}
      ${retryRow}
      <div class="picker-section">
        <div class="picker-section-label">Bayern &amp; Baden-Württemberg</div>
        <div class="picker-pills">${pills(DE_KEYS)}</div>
      </div>
      <div class="picker-section">
        <div class="picker-section-label">Österreich</div>
        <div class="picker-pills">${pills(AT_KEYS)}</div>
      </div>
    </div>`;

  announce(permissionDenied
    ? 'Standortzugriff nicht erlaubt. Bitte wähle einen Ort aus der Liste.'
    : 'Standort nicht ermittelbar. Bitte wähle einen Ort aus der Liste.');

  const picker = document.querySelector('#content .location-picker');
  if (debugInfo) picker.querySelector('.picker-debug').textContent = 'Diagnose: ' + debugInfo;
  picker.addEventListener('click', e => {
    if (e.target.closest('#retryGeoBtn')) { requestGeo(); return; }
    const pill = e.target.closest('.picker-pill');
    if (!pill) return;
    geoSeq++; realNameSeq++;
    state.locationKey    = pill.dataset.key;
    state.locationSource = 'manual';
    state.customCoords   = null;
    state.snapDistanceKm = null;
    document.getElementById('locationName').textContent = LOCATIONS[pill.dataset.key].name;
    loadData();
    syncPushSubscription();
  });
}

// ─── Geolocation ─────────────────────────────────────────────────────────────
// `background: true` is used for the silent refresh that follows a
// cache-hydrated render at startup: it must not blank out the already
// visible cached view with the spinner/picker while it re-checks GPS.
// Beyond SNAP_MAX_KM, loadData() already avoids misattributing a distant
// city's DWD/LGL station — but the label itself still needs to say so,
// otherwise "Nürnberg" reads as an exact match for someone in Berlin.
function locationLabel(key, distanceKm) {
  const name = LOCATIONS[key]?.name ?? 'Standort';
  return distanceKm != null && distanceKm > SNAP_MAX_KM ? `≈ ${name}` : name;
}

// Sequencing token for the reverse-geocode lookup kicked off in
// onSuccess() below — same reasoning as loadSeq: if a newer GPS fix comes
// in (retry, background refresh, manual "refresh location" tap) while an
// older lookup is still in flight, the older one must not win the race
// and overwrite the newer fix's name.
let realNameSeq = 0;
let geoSeq = 0;

// Shown when a refresh can't get a fix but a forecast is already on screen.
// Replacing that forecast with the full city picker made a failed GPS
// attempt look like the data had been lost. The picker is one tap away.
function showKeptViewGeoFailure(permissionDenied) {
  const message = permissionDenied
    ? 'Standortzugriff nicht erlaubt. Die letzte Ansicht bleibt erhalten.'
    : 'Standort konnte gerade nicht ermittelt werden. Die letzte Ansicht bleibt erhalten.';
  announce(message);
  document.getElementById('geoFailBanner')?.remove();
  const banner = document.createElement('div');
  banner.id = 'geoFailBanner';
  banner.className = 'geo-fail';
  const text = document.createElement('p');
  text.textContent = message;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'share-btn';
  btn.id = 'openPickerBtn';
  btn.textContent = 'Anderen Ort wählen';
  btn.addEventListener('click', () => showLocationPicker(permissionDenied));
  banner.append(text, btn);
  document.getElementById('content').prepend(banner);
}

export function initLocationDialog() {
  const dialog = document.getElementById('locationDialog');
  const choices = document.getElementById('locationChoices');
  const groups = [['Bayern & Baden-Württemberg', 'DE'], ['Österreich', 'AT']];
  for (const [label, country] of groups) {
    const group = document.createElement('div');
    group.className = 'picker-section';
    const title = document.createElement('h3');
    title.className = 'picker-section-label';
    title.textContent = label;
    const pills = document.createElement('div');
    pills.className = 'picker-pills';
    for (const [key, loc] of Object.entries(LOCATIONS).filter(([,loc]) => loc.country === country)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'choice-pill';
      button.textContent = loc.name;
      button.addEventListener('click', () => {
        geoSeq++; realNameSeq++;
        document.getElementById('geoBtn').classList.remove('loading');
        document.getElementById('chooseLocationBtn')?.classList.remove('loading');
        state.locationKey = key;
        state.locationSource = 'manual';
        state.customCoords = null;
        state.snapDistanceKm = null;
        document.getElementById('locationName').textContent = loc.name;
        dialog.close();
        loadData();
        syncPushSubscription();
      });
      pills.appendChild(button);
    }
    group.append(title, pills);
    choices.appendChild(group);
  }
  document.getElementById('chooseLocationBtn').addEventListener('click', () => dialog.showModal());
  document.getElementById('closeLocationDialog').addEventListener('click', () => dialog.close());
  document.getElementById('geoBtn').addEventListener('click', () => dialog.close());
}

export function requestGeo({ background = false } = {}) {
  const requestId = ++geoSeq;
  const btn    = document.getElementById('geoBtn');
  const pill   = document.getElementById('chooseLocationBtn');
  const nameEl = document.getElementById('locationName');
  const keepView = !!state.data;

  if (!navigator.geolocation) {
    if (background) return;
    if (keepView) { showKeptViewGeoFailure(false); return; }
    showLocationPicker(false, 'navigator.geolocation nicht verfügbar (kein HTTPS oder nicht unterstützt).');
    return;
  }

  btn.classList.add('loading');
  pill?.classList.add('loading');
  if (!background && !keepView) {
    nameEl.textContent = 'Standort wird ermittelt …';
    showLoading();
  }

  const onSuccess = ({ coords }) => {
    if (requestId !== geoSeq) return;
    btn.classList.remove('loading');
    pill?.classList.remove('loading');
    const { key: nearest, distanceKm } = nearestLocation(coords.latitude, coords.longitude);
    state.locationSource = 'gps';
    state.locationKey    = nearest;
    state.customCoords   = { lat: coords.latitude, lon: coords.longitude };
    state.snapDistanceKm = distanceKm;
    // Immediate placeholder — the anchor-city snap, available synchronously —
    // swapped out for the real place name below once reverse geocoding
    // resolves (or left in place if that fails).
    nameEl.textContent = locationLabel(nearest, distanceKm);
    loadData({ silent: background && !!state.data });
    syncPushSubscription();

    const seq = ++realNameSeq;
    reverseGeocode(coords.latitude, coords.longitude).then((name) => {
      if (seq !== realNameSeq || state.locationSource !== 'gps' || !name) return; // superseded by a newer fix, or lookup failed
      nameEl.textContent = name;
      if (state.data) saveCache(name);
      syncPushSubscription();
    });
  };

  const ERR_NAMES = { 1: 'PERMISSION_DENIED', 2: 'POSITION_UNAVAILABLE', 3: 'TIMEOUT' };

  const onFinalError = (err) => {
    if (requestId !== geoSeq) return;
    btn.classList.remove('loading');
    pill?.classList.remove('loading');
    if (background && state.data) {
      console.warn('Background geolocation refresh failed, keeping cached view', err.code, err.message);
      // GPS failure does not prevent fetching pollen for the saved fix.
      loadData({ silent: true });
      return;
    }
    console.error('Geolocation error', err.code, err.message);
    if (state.data) {
      render();
      showKeptViewGeoFailure(err.code === 1);
      return;
    }
    const info = `Code ${err.code} (${ERR_NAMES[err.code] || 'unbekannt'})${err.message ? ' – ' + err.message : ''}`;
    showLocationPicker(err.code === 1, info);
  };

  navigator.geolocation.getCurrentPosition(
    onSuccess,
    (err) => {
      if (requestId !== geoSeq) return;
      // iOS frequently times out or reports POSITION_UNAVAILABLE on the
      // first high-accuracy fix (cold GPS start, indoors, weak signal).
      // Retry once with relaxed accuracy and a longer timeout before
      // giving up. A permission denial won't change on retry, so skip
      // straight to the picker in that case.
      if (err.code === 1) { onFinalError(err); return; }
      navigator.geolocation.getCurrentPosition(
        onSuccess,
        onFinalError,
        { enableHighAccuracy: false, timeout: 20000, maximumAge: 300000 }
      );
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 300000 }
  );
}
