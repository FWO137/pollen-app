import { LOCATIONS, nearestLocation, sanitizeCachedForecast, localDateStr } from './logic.mjs';
import { state, currentLoc, forecastLocationKey } from './state.mjs';
import { clearRawCaches } from './api.mjs';
import { loadCache, loadSymptoms } from './storage.mjs';
import { loadData } from './forecast.mjs';
import { initLocationDialog, requestGeo } from './location.mjs';
import { render, renderDayTabs, syncTabs } from './ui/forecast.mjs';
import { renderSymptomSection, saveTodaySymptom } from './ui/symptoms.mjs';
import { renderTrendView } from './ui/trend.mjs';
import { loadTrend } from './history.mjs';
import { initTheme, initAllergens } from './settings.mjs';
import { initNotifyUI, syncPushSubscription } from './push.mjs';

import { initHealthUI } from './ui/health.mjs';

export function init() {
  // The dock links to actual sections without replacing DOM (including a
  // partially written diary note). Track the current section, even when
  // scrolling manually. The same links form a header nav on wide screens.
  const sectionNav = document.getElementById('sectionNav');
  const sectionLinks = [...sectionNav.querySelectorAll('a')];
  let pendingFrame = false;
  const syncSection = () => {
    pendingFrame = false;
    const end = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 3;
    const wide = matchMedia('(min-width: 860px)').matches;
    const threshold = Math.min(140, window.innerHeight * .25);
    let active = wide && sectionLinks[1].getAttribute('aria-current') === 'location'
      ? sectionLinks[1] : sectionLinks[0];
    for (const link of sectionLinks.slice(1)) {
      const target = document.querySelector(link.hash);
      if (target?.getClientRects().length && target.getBoundingClientRect().top <= threshold &&
          !(wide && link.hash === '#dashboardSide')) active = link;
    }
    if (window.scrollY > 0 && end && document.getElementById('settings').getBoundingClientRect().top < window.innerHeight) active = sectionLinks.at(-1);
    sectionLinks.forEach(link => link === active ? link.setAttribute('aria-current', 'location') : link.removeAttribute('aria-current'));
  };
  window.addEventListener('scroll', () => {
    if (!pendingFrame) { pendingFrame = true; requestAnimationFrame(syncSection); }
  }, { passive: true });
  sectionNav.addEventListener('click', e => {
    const link = e.target.closest('a');
    if (!link) return;
    if (link.hash === '#dashboardSide' && !document.getElementById('dashboardSide').getClientRects().length) {
      e.preventDefault();
      return;
    }
    sectionLinks.forEach(item => item === link ? item.setAttribute('aria-current', 'location') : item.removeAttribute('aria-current'));
  });
  document.getElementById('content').addEventListener('click', e => {
    if (e.target.closest('.filter-link')) document.getElementById('allergenSettings').open = true;
  });
  initLocationDialog();
  initHealthUI();
  document.getElementById('summary').addEventListener('click', e => {
    if (!e.target.closest('#refreshDataBtn')) return;
    clearRawCaches();
    e.target.closest('#refreshDataBtn').disabled = true;
    loadData({ silent: true });
  });
  // ─── Events ──────────────────────────────────────────────────────────────────
  document.getElementById('dayTabs').addEventListener('click', e => {
    const tab = e.target.closest('.day-tab');
    if (!tab) return;
    state.selectedDay = parseInt(tab.dataset.day, 10);
    syncTabs();
    render();
  });

  document.getElementById('geoBtn').addEventListener('click', () => {
    clearRawCaches();
    // Keep state.data until the fix actually succeeds. Clearing it first
    // used to wipe a good forecast when geolocation then failed.
    requestGeo();
  });

  // Tapping a pollen row shows its own history in the trend section
  // (renderTrendView() explains missing days). Delegated on #content, which persists across render()'s
  // replaceChildren() calls, so this only needs wiring up once.
  function togglePollenSelection(key) {
    state.selectedPollen = state.selectedPollen === key ? null : key;
    render();
    renderTrendView();
    if (state.selectedPollen && matchMedia('(max-width: 859px)').matches) {
      document.getElementById('trendSection').scrollIntoView({ block: 'start', behavior: 'auto' });
    }
  }
  document.getElementById('content').addEventListener('click', e => {
    const row = e.target.closest('.p-row');
    if (!row) return;
    togglePollenSelection(row.dataset.pollen);
  });
  document.getElementById('content').addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = e.target.closest('.p-row');
    if (!row) return;
    e.preventDefault();
    togglePollenSelection(row.dataset.pollen);
  });

  // Symptom diary card — delegated once on the persistent container, same
  // as #content above, since renderSymptomSection() replaces its children.
  document.getElementById('symptomSection').addEventListener('click', e => {
    const opt = e.target.closest('.sym-opt');
    if (opt) { saveTodaySymptom(opt.dataset.severity, renderTrendView); return; }
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (action === 'edit') {
      state.symptomEditing = true;
      renderSymptomSection();
      (document.querySelector('#symptomSection .sym-opt[aria-pressed="true"]')
        ?? document.querySelector('#symptomSection .sym-opt'))?.focus();
    } else if (action === 'cancel') {
      state.symptomEditing = false;
      renderSymptomSection();
      document.querySelector('#symptomSection .sym-summary')?.focus();
    }
  });
  // Enter in the note field saves with the already-selected level (when
  // editing an existing entry) — otherwise a level still has to be picked.
  document.getElementById('symptomSection').addEventListener('keydown', e => {
    if (e.key !== 'Enter' || !e.target.closest('.sym-note')) return;
    const pressed = document.querySelector('#symptomSection .sym-opt[aria-pressed="true"]');
    if (!pressed) return;
    e.preventDefault();
    saveTodaySymptom(pressed.dataset.severity, renderTrendView);
  });

  // ─── Staleness refresh on return-to-tab ─────────────────────────────────────
  // DWD refreshes once a day, LGL/Open-Meteo hourly — with no other trigger,
  // a tab left open all day (or backgrounded and returned to) would keep
  // showing the same data indefinitely. Re-fetch silently once it's old
  // enough, using whatever location is already active (no new GPS fix —
  // a manually-picked city shouldn't get silently swapped for one).
  const STALE_MS = 30 * 60 * 1000; // 30 minutes

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    // A tab/PWA left open overnight must not keep offering yesterday's
    // diary entry as "today". Only on an actual date change, so returning
    // mid-edit doesn't wipe a half-typed note.
    if (state.symptomDay && state.symptomDay !== localDateStr()) {
      renderSymptomSection();
      renderTrendView();
    }
    refreshIfStale();
  });

  function refreshIfStale() {
    if (document.visibilityState !== 'visible' || (!state.data && !state.customCoords && state.locationSource !== 'manual')) return;
    if (state.dataFetchedAt != null && Date.now() - state.dataFetchedAt < STALE_MS) return;
    if (state.data) render(); // remove expired rows immediately, even offline
    clearRawCaches();
    loadData({ silent: true });
  }
  window.addEventListener('online', () => {
    if (state.cachedView && state.data) {
      clearRawCaches();
      loadData({ silent: true });
    } else refreshIfStale();
  });
  setInterval(refreshIfStale, STALE_MS);

  // ─── Init ────────────────────────────────────────────────────────────────────
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Non-critical: app shell caching / Android install-prompt only.
    });
  }

  renderDayTabs();
  initTheme();
  initAllergens();
  initNotifyUI();
  state.symptoms = loadSymptoms();

  const cached = loadCache();
  if (cached) {
    state.locationKey    = cached.locationKey ?? state.locationKey;
    state.locationSource = cached.locationSource;
    state.customCoords   = cached.customCoords ?? null;
    state.snapDistanceKm = state.customCoords ? nearestLocation(state.customCoords.lat, state.customCoords.lon).distanceKm : null;
    state.dataLocationKey = forecastLocationKey(currentLoc());
    state.data = sanitizeCachedForecast(
      cached.dataLocationKey === state.dataLocationKey ? cached.data : []);
    state.sourceStates = cached.sourceStates && typeof cached.sourceStates === 'object'
      ? Object.fromEntries(Object.entries(cached.sourceStates).filter(([source, status]) =>
        ['dwd', 'lgl', 'om'].includes(source) && ['available', 'unavailable', 'no-current-data'].includes(status))) : {};
    state.dataFetchedAt = Number.isFinite(cached.savedAt) && cached.savedAt > 0 && cached.savedAt <= Date.now() ? cached.savedAt : null;
    state.cachedView = true;
    state.lglStationName = currentLoc()?.lglName ?? null;
    document.getElementById('locationName').textContent =
      cached.locationName || LOCATIONS[state.locationKey]?.name || 'Standort';
    renderDayTabs();
    render();
    loadTrend();
    if (state.locationSource === 'gps') requestGeo({ background: true });
    else loadData({ silent: true });
  } else {
    requestGeo();
  }
  // Push the allergen filter and place already stored on this device.
  // No-op until a subscription exists; an update does not repeat the
  // "Benachrichtigungen aktiviert" confirmation.
  syncPushSubscription();
}
