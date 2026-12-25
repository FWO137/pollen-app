import { prepareForecast, processWeather } from './logic.mjs';
import { state, currentLoc, forecastLocationKey, hasForecastData } from './state.mjs';
import { fetchDWD, fetchOM, fetchLGL, fetchWeather } from './api.mjs';
import { saveCache } from './storage.mjs';
import { render, renderDayTabs } from './ui/forecast.mjs';
import { showLoading, showError } from './ui/status.mjs';
import { loadTrend, recordTodayHistory, hydrateTrend } from './history.mjs';

// ─── Load ────────────────────────────────────────────────────────────────────
// Sequencing token: if a manual refresh is triggered while a background
// refresh (or another manual one) is still in flight, both run
// concurrently — without this, whichever network response happens to
// land last would win and overwrite the other's result, regardless of
// which request was actually the most recent/intended one.
let loadSeq = 0;

// `silent`: true for background refreshes that already have a rendered
// view on screen — skips the full-screen spinner/error takeover so the
// stale-but-good view stays up instead of flashing to a loading state.
// Same location-resolution rules loadData() uses to fetch pollen data —
// shared so the push-notification subscription (below) targets exactly
// the location currently being displayed, snap-distance guard included.
export async function loadData({ silent = false } = {}) {
  const seq = ++loadSeq;
  const loc = currentLoc();
  const key = forecastLocationKey(loc);
  const sameLocation = !!key && state.dataLocationKey === key;
  if (!sameLocation) {
    // Never retain another location's pollen/rain/history under a new
    // name if GPS changed or a manual city lookup fails.
    state.data = null;
    state.dataFetchedAt = null;
    state.sourceStates = {};
    state.rainByDate = null;
    state.history = null;
    state.trendDate = null;
    state.selectedPollen = null;
    state.selectedDay = 0;
    hydrateTrend(loc);
  }
  if (!silent || !state.data) showLoading();
  state.lglStationName = loc?.lglName ?? null;

  try {
    if (!key) throw new Error('Standort nicht verfügbar');
    const dwdRegion = loc.country === 'DE' ? loc.dwd ?? null : null;
    const stationId = loc.lgl ?? null;
    const weatherPromise = fetchWeather(loc.lat, loc.lon).then(processWeather).catch(() => null);
    const [rawDwd, rawOM, rawLgl] = await Promise.all([
      dwdRegion != null ? fetchDWD().catch(() => null) : null,
      fetchOM(loc.lat, loc.lon).catch(() => null),
      stationId ? fetchLGL().catch(() => null) : null,
    ]);
    if (seq !== loadSeq || key !== forecastLocationKey(currentLoc())) return;
    const referenceDate = new Date();
    const { days, sourceStates } = prepareForecast({ rawDwd, rawOM, rawLgl, dwdRegion, stationId, referenceDate });
    state.sourceStates = sourceStates;
    if (!hasForecastData(days)) throw new Error('Keine aktuellen Pollendaten verfügbar');

    const dayChanged = state.data?.[0]?.date !== days[0]?.date;
    state.data = days;
    if (dayChanged || state.selectedDay >= days.length) state.selectedDay = 0;
    state.dataLocationKey = key;
    state.dataFetchedAt = referenceDate.getTime();
    state.cachedView = false;
    renderDayTabs();
    render();
    saveCache(document.getElementById('locationName').textContent);
    recordTodayHistory(loc, days[0], state.dataFetchedAt);
    loadTrend();
    weatherPromise.then(rainByDate => {
      if (seq !== loadSeq || key !== forecastLocationKey(currentLoc())) return;
      state.rainByDate = rainByDate;
      render();
    });
  } catch (err) {
    if (seq !== loadSeq || key !== forecastLocationKey(currentLoc())) return;
    if (sameLocation && state.data) {
      // Keep only still-valid cached values and do not claim a fresh
      // origin timestamp; even an empty view is explicitly "Keine Daten".
      state.cachedView = true;
      render();
    } else {
      state.data = null;
      showError(err.message);
      loadTrend();
    }
  }
}
