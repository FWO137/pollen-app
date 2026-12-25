import { makeHistoryEntry, mergePollenHistory } from './logic.mjs';
import { state, currentLoc, forecastLocationKey } from './state.mjs';
import { fetchWithTimeout } from './api.mjs';
import { renderTrendView } from './ui/trend.mjs';

// A small, device-local history; no new server-side user/location registry.
// The most recently used eight location cells have up to 90 days each.
// Server samples (known cities / existing push locations) are cached too.
const STORAGE_KEY = 'pollenHistoryV1';
const MAX_LOCATIONS = 8;
const memory = new Map();
let trendSeq = 0;

function readLocations() {
  let saved = [];
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    if (Array.isArray(raw)) saved = raw.filter(row => typeof row?.key === 'string' && row.key.length <= 100
      && Number.isFinite(row.usedAt) && Array.isArray(row.history));
  } catch {} // storage blocked/corrupt; the session still works
  const byKey = new Map(saved.map(row => [row.key, row]));
  for (const [key, row] of memory) {
    const old = byKey.get(key);
    byKey.set(key, { key, usedAt: Math.max(old?.usedAt ?? 0, row.usedAt),
      history: mergePollenHistory([old?.history, row.history]) });
  }
  return byKey;
}

function readHistory(key) {
  return mergePollenHistory([readLocations().get(key)?.history]);
}

function rememberHistory(key, history) {
  const locations = readLocations();
  const next = { key, usedAt: Date.now(), history: mergePollenHistory([locations.get(key)?.history, history]) };
  locations.set(key, next);
  const recent = [...locations.values()].map(row => ({ ...row, history: mergePollenHistory([row.history]) }))
    .filter(row => row.history.length).sort((a, b) => b.usedAt - a.usedAt || Number(b.key === key) - Number(a.key === key)).slice(0, MAX_LOCATIONS);
  memory.clear();
  for (const row of recent) memory.set(row.key, row);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(recent)); } catch {}
  return next.history;
}

export function recordTodayHistory(loc, day, capturedAt) {
  const key = forecastLocationKey(loc);
  const entry = day && makeHistoryEntry(day.date, day.pollens, new Date(capturedAt));
  if (key && entry) rememberHistory(key, [entry]);
}

export function hydrateTrend(loc = currentLoc()) {
  const key = forecastLocationKey(loc);
  state.history = key ? readHistory(key) : null;
  renderTrendView();
}

export async function loadTrend() {
  const seq = ++trendSeq;
  const loc = currentLoc();
  const key = forecastLocationKey(loc);
  if (!key) { state.history = null; renderTrendView(); return; }
  // Local data is visible immediately even if the server is offline.
  hydrateTrend(loc);
  try {
    // Match the server's existing rounded history key. No symptom notes or
    // exact GPS fix are sent in this request, and the endpoint remains GET.
    const r = await fetchWithTimeout(`/.netlify/functions/history?lat=${loc.lat.toFixed(2)}&lon=${loc.lon.toFixed(2)}`, 5000);
    if (!r.ok) throw new Error('history ' + r.status);
    const { history } = await r.json();
    if (seq !== trendSeq || key !== forecastLocationKey(currentLoc())) return;
    state.history = rememberHistory(key, history);
    renderTrendView();
  } catch {
    // Do not discard the local archive or reopen the push opt-in prompt.
  }
}
