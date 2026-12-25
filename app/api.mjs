import { POLLEN } from './logic.mjs';

let dwdCache = null;
let lglCache = null;
const RAW_CACHE_MS = 30 * 60 * 1000;

// ─── fetch with timeout ──────────────────────────────────────────────────────
// Plain fetch() has no timeout; a stalled request would otherwise leave the
// loading spinner stuck forever instead of surfacing a retryable error.
export async function fetchWithTimeout(url, timeoutMs = 10000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('Zeitüberschreitung beim Laden');
    throw err;
  } finally {
    clearTimeout(t);
  }
}

// ─── DWD API ─────────────────────────────────────────────────────────────────
// Netlify proxies DWD and ePIN to the same origin.
function dwdFetchUrl() { return '/dwd-api'; }

export async function fetchDWD() {
  if (dwdCache && Date.now() - dwdCache.at < RAW_CACHE_MS) return dwdCache.data;
  const r = await fetchWithTimeout(dwdFetchUrl());
  if (!r.ok) throw new Error('DWD ' + r.status);
  const data = await r.json();
  dwdCache = { data, at: Date.now() };
  return data;
}

// ─── Open-Meteo API ───────────────────────────────────────────────────────────
// DWD only ever covers 3 days (today/tomorrow/dayafter_to) and LGL only
// "today", but Open-Meteo can forecast further out — request a full week
// so days 4-7 still show something (Open-Meteo-only, same graceful
// fallback buildDays()/pollenDisplay() already do for a stale DWD day).
export async function fetchOM(lat, lon) {
  const vars = POLLEN.filter(p => p.om).map(p => p.om).join(',');
  const url = `https://air-quality-api.open-meteo.com/v1/air-quality`
    + `?latitude=${lat}&longitude=${lon}&hourly=${vars}&timezone=Europe%2FBerlin&timeformat=unixtime&forecast_days=7`;
  const r = await fetchWithTimeout(url);
  if (!r.ok) throw new Error('Open-Meteo ' + r.status);
  return r.json();
}

// Separate free Open-Meteo endpoint (regular weather forecast, not the
// air-quality one above) for the rain hint — non-critical, so a failure
// here (caught by the caller) should never block or error out the actual
// pollen data.
export async function fetchWeather(lat, lon) {
  const url = `https://api.open-meteo.com/v1/forecast`
    + `?latitude=${lat}&longitude=${lon}&daily=precipitation_sum&timezone=Europe%2FBerlin&forecast_days=7`;
  const r = await fetchWithTimeout(url);
  if (!r.ok) throw new Error('Open-Meteo Weather ' + r.status);
  return r.json();
}

// ─── Reverse geocoding (display name only) ──────────────────────────────────
// nearestLocation() below snaps a GPS fix to the closest of a fixed list of
// anchor cities — that snap is what the backend needs (DWD only publishes
// per-region data, LGL/ePIN only per-station), but it is not where the user
// actually is, so showing it as "the location" reads as wrong once you're
// more than a few km from one of those anchors. Reverse-geocode the real
// fix for display only; currentLoc() (below) still feeds the exact
// coordinates to Open-Meteo and the snapped dwd/lgl ids to DWD/LGL exactly
// as before.
//
// Uses Nominatim (OpenStreetMap) rather than a commercial free-tier API:
// this was tried first with BigDataCloud's reverse-geocode-client, but
// its free dataset only resolves small villages to the nearest larger
// town it classifies as a "city" (reported: Julbach -> "Pfarrkirchen",
// exactly the anchor-city snap this feature exists to get away from).
// OSM's community-mapped `address.village`/`address.town` coverage for
// German villages is far more granular. Client-side use like this is
// within Nominatim's usage policy at this app's request volume (one
// lookup per location refresh, well under its 1 req/s limit) —
// https://operations.osmfoundation.org/policies/nominatim/
function reverseGeocodeUrl(lat, lon) {
  return `https://nominatim.openstreetmap.org/reverse`
    + `?format=jsonv2&lat=${lat}&lon=${lon}&zoom=16&addressdetails=1&accept-language=de`;
}

export async function reverseGeocode(lat, lon) {
  try {
    const r = await fetchWithTimeout(reverseGeocodeUrl(lat, lon), 6000);
    if (!r.ok) return null;
    const { address: a } = await r.json();
    // Ordered most to least specific — a small village only has
    // `village`/`hamlet` populated, a larger place only `town`/`city`.
    return a?.village || a?.town || a?.city || a?.municipality || a?.hamlet || a?.suburb || null;
  } catch {
    return null; // offline / API down — the snapped anchor-city label stays as a fallback
  }
}

// ─── LGL Bayern ePIN API ─────────────────────────────────────────────────────
function lglFetchUrl() { return '/lgl-api'; }

export async function fetchLGL() {
  if (lglCache && Date.now() - lglCache.at < RAW_CACHE_MS) return lglCache.data;
  const r = await fetchWithTimeout(lglFetchUrl());
  if (!r.ok) throw new Error('LGL ' + r.status);
  const data = await r.json();
  lglCache = { data, at: Date.now() };
  return data;
}


export function clearRawCaches() { dwdCache = null; lglCache = null; }
