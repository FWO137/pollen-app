import { LOCATIONS, sanitizeSymptomEntries, pruneSymptomEntries, localDateStr } from './logic.mjs';
import { state, currentLoc, forecastLocationKey } from './state.mjs';

// ─── Cache (localStorage) ────────────────────────────────────────────────────
// Lets the app render instantly from the last known state on revisit,
// instead of always blocking on a fresh GPS fix + 3 API calls first.
const CACHE_KEY = 'pollenCacheV1';

export function loadCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw);
    if (!c || !Array.isArray(c.data)) return null;
    if (c.customCoords && (!Number.isFinite(c.customCoords.lat) || !Number.isFinite(c.customCoords.lon) ||
        Math.abs(c.customCoords.lat) > 90 || Math.abs(c.customCoords.lon) > 180)) c.customCoords = null;
    // localStorage is an external boundary — a locationKey that no longer
    // exists in LOCATIONS (stale cache from an older version of this app,
    // or hand-edited) combined with no GPS coords to fall back on would
    // otherwise crash loadData() trying to read .lgl off an undefined
    // "snapped" location. Fall back to a known-good default instead.
    if (!c.customCoords && !LOCATIONS[c.locationKey]) {
      c.locationKey = 'munich';
    }
    // Caches written before locationSource existed: a saved GPS fix has
    // coordinates, a picked city does not.
    if (c.locationSource !== 'manual' && c.locationSource !== 'gps') {
      c.locationSource = c.customCoords ? 'gps' : 'manual';
    }
    return c;
  } catch {
    return null;
  }
}

export function saveCache(locationName) {
  if (!state.data || state.dataLocationKey !== forecastLocationKey(currentLoc())) return;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      locationKey:    state.locationKey,
      locationSource: state.locationSource,
      customCoords:   state.customCoords,
      data:          state.data,
      sourceStates:  state.sourceStates,
      dataLocationKey: state.dataLocationKey,
      locationName,
      savedAt:       state.dataFetchedAt,
    }));
  } catch {
    // localStorage unavailable (e.g. private browsing) — cache is a nice-to-have, skip it.
  }
}

// ─── Symptom diary (localStorage) ────────────────────────────────────────────
// The user's own entries, device-local only (no backend by design). Unlike
// CACHE_KEY this isn't disposable — it's the only copy — so it gets its
// own key and is never cleared by a data refresh.
const SYMPTOM_KEY = 'pollenSymptomsV1';

export function loadSymptoms() {
  try {
    return pruneSymptomEntries(sanitizeSymptomEntries(JSON.parse(localStorage.getItem(SYMPTOM_KEY) || '[]')), localDateStr());
  } catch {
    return [];
  }
}

export function saveSymptoms() {
  try {
    localStorage.setItem(SYMPTOM_KEY, JSON.stringify(state.symptoms));
    return true;
  } catch {
    return false; // private browsing / quota — the entry still shows for this session
  }
}
