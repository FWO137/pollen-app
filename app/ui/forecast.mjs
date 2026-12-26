import { POLLEN, LEVELS, SUMMARY_DE, RAIN_THRESHOLD_MM, overallLevel, isInSeason, fmtDate, fmtDataTimestamp, sanitizeCachedForecast, berlinDateStr, pollenCoverage, pollenDisplay, localDateStr } from '../logic.mjs';
import { state, isMine } from '../state.mjs';
import { setGlow, announce, showError } from './status.mjs';
import { renderSymptomSection } from './symptoms.mjs';

const POLLEN_ICONS = {
  hazel: 'icon-hasel',
  alder: 'icon-erle',
  birch: 'icon-birke',
  grass: 'icon-graeser',
  mugwort: 'icon-beifuss',
  ragweed: 'icon-ambrosia',
};
const LEVEL_SHORT = { none: 'Kaum', low: 'Gering', medium: 'Mittel', high: 'Hoch', 'very-high': 'Sehr hoch' };
const SCALE_LABELS = ['Kaum', 'Gering', 'Mittel', 'Hoch', 'Sehr hoch'];

function pollenIconHtml(key, size = '') {
  const file = POLLEN_ICONS[key];
  const sizeClass = size ? ` p-icon-${size}` : '';
  if (file) {
    return `<span class="p-icon${sizeClass}" aria-hidden="true"><img src="/assets/botanical/${file}.webp" alt=""></span>`;
  }
  return `<span class="p-icon p-icon-fallback${sizeClass}" aria-hidden="true"></span>`;
}

function splitSummary(label) {
  const cut = label.lastIndexOf(' ');
  if (cut < 0) return { word: label, rest: '' };
  return { word: label.slice(0, cut), rest: label.slice(cut + 1) };
}

// Overall level & dominant pollen for one day — only counting the
// user's own allergens once a "Meine Allergene" selection is active.
function daySummary(dayData) {
  const coverage = pollenCoverage(dayData.pollens, state.allergens);
  const overall = coverage.available ? overallLevel(dayData.pollens, state.allergens) : null;

  let dominant = null, domIdx = -1;
  for (const p of POLLEN) {
    if (!isMine(p.key)) continue;
    const entry = dayData.pollens[p.key];
    if (!entry) continue;
    const idx = LEVELS.indexOf(entry.level);
    if (idx > domIdx) { domIdx = idx; dominant = p; }
  }
  return { overall, dominant, domIdx, coverage };
}

// Glow + hero only. Split out of render() so toggling an allergen can
// update these in place without rebuilding the pollen list below.
export function renderHero(dayData) {
  const { overall, dominant, domIdx, coverage } = daySummary(dayData);

  setGlow(overall ?? '');

  const summaryLabel = overall ? SUMMARY_DE[overall] : 'Keine Daten';
  const levelIndex = LEVELS.indexOf(overall);
  const dominantLabel = dominant && domIdx > 0
    ? `Hauptbelastung: <strong>${dominant.name}</strong>`
    : coverage.available ? 'Keine aktiven Pollen in verfügbaren Werten' : 'Belastung nicht beurteilbar';

  // Rain washes pollen out of the air — worth a hint on days with
  // meaningful rainfall, but only while there's actually a load to wash
  // out (skip it once the level is already "none"). Best-effort: the
  // hint just doesn't render if the weather fetch failed or is still in
  // flight, same as the trend section.
  const rainMm = state.rainByDate?.[dayData.date];
  const rainExpected = overall != null && overall !== 'none' && rainMm != null && rainMm >= RAIN_THRESHOLD_MM;
  const todayStr = berlinDateStr();
  const rainHtml = rainExpected
    ? `<div class="rain-hint"><img class="rain-leaf-light" src="/assets/botanical/rain-leaf.webp" alt=""><img class="rain-leaf-dark" src="/assets/botanical/rain-leaf-dark.webp" alt="">Regen ${dayData.date === todayStr ? 'heute' : 'an diesem Tag'} erwartet – die Belastung sinkt dann oft.</div>`
    : '';
  const season = overall && overall !== 'none' ? 'spring' : 'winter';
  const heading = splitSummary(summaryLabel);

  const summaryEl = document.getElementById('summary');
  summaryEl.style.display = 'block';
  document.getElementById('forecastBlock').hidden = false;
  summaryEl.innerHTML = `
    <div class="hero l-${overall ?? 'unknown'} hero-season-${season}">
      <div class="hero-accent" aria-hidden="true"></div>
      <div class="hero-art" aria-hidden="true">
        <img class="hero-art-spring hero-art-light" src="/assets/botanical/hero-spring.webp" alt="">
        <img class="hero-art-spring hero-art-dark" src="/assets/botanical/hero-spring-dark.webp" alt="">
        <img class="hero-art-winter hero-art-light" src="/assets/botanical/hero-winter.webp" alt="">
        <img class="hero-art-winter hero-art-dark" src="/assets/botanical/hero-winter-dark.webp" alt="">
      </div>
      <div class="hero-copy">
        <span class="hero-date">${dayData.date === todayStr ? 'Heute · ' : ''}${new Date(dayData.date + 'T12:00:00').toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long' })}</span>
        <div class="hero-eyebrow">Pollenbelastung${state.allergens ? ' · Meine Allergene' : ''}</div>
        <h1 class="hero-level l-${overall ?? 'unknown'}"><span class="hero-level-word">${heading.word}</span>${heading.rest ? ` <span class="hero-level-rest">${heading.rest}</span>` : ''}</h1>
        <div class="hero-meta"><span>${dominantLabel}</span></div>
      </div>
      <div class="hero-scale-wrap">
        <div class="hero-meter" aria-hidden="true">${LEVELS.map((level, i) => '<span class="l-' + level + (levelIndex === i ? ' current' : '') + (levelIndex > i ? ' filled' : '') + '"></span>').join('')}</div>
        <div class="hero-scale" aria-hidden="true">${SCALE_LABELS.map(label => `<span>${label}</span>`).join('')}</div>
      </div>
      ${rainHtml}
      <div class="hero-bottom">
        <div class="quality-coverage"><span class="coverage-value">${coverage.available}/${coverage.total}</span> <span>Pollenarten mit aktuellen Werten${state.cachedView ? '<br>Zwischengespeichert' : ''}</span></div>
        <button class="hero-refresh" type="button" id="refreshDataBtn"><span class="refresh-symbol" aria-hidden="true">↻</span>Aktualisieren</button>
      </div>
    </div>`;

  const dominantText = dominant && domIdx > 0 ? `, Hauptbelastung ${dominant.name}` : '';
  const locName = document.getElementById('locationName').textContent || 'deinen Standort';
  announce(`${summaryLabel} für ${locName}${dominantText}; ${coverage.available} von ${coverage.total} Pollenarten verfügbar`);
}

export function render() {
  if (!state.data?.length) return showError('Keine Daten verfügbar');
  const previousDate = state.data[0]?.date;
  const previousLevels = state.data.map(d => daySummary(d).overall).join(',');
  state.data = sanitizeCachedForecast(state.data);
  if (previousDate !== state.data[0]?.date || state.selectedDay >= state.data.length) {
    state.selectedDay = 0;
    renderDayTabs();
  } else if (previousLevels !== state.data.map(d => daySummary(d).overall).join(',')) renderDayTabs();
  const dayData = state.data[state.selectedDay];
  if (!dayData) return showError('Prognosedaten nicht verfügbar');

  const SOURCE_LABELS = {
    lgl: state.lglStationName ? `LGL Bayern ePIN (${state.lglStationName})` : 'LGL Bayern ePIN',
    dwd: 'DWD',
    om: 'Open-Meteo',
  };
  const SOURCE_SHORT = { lgl: 'ePIN · Messung', dwd: 'DWD · Prognose', om: 'OM · Modell' };
  const usedSources = new Map();
  for (const p of POLLEN) {
    const entry = dayData.pollens[p.key];
    if (!entry) continue;
    const timestamps = usedSources.get(entry.source) ?? new Set();
    timestamps.add(entry.timestamp);
    usedSources.set(entry.source, timestamps);
  }

  renderHero(dayData);

  // Only (re)built when hidden or the day rolled over — not on every
  // render(), which also runs per day-tab click and would otherwise wipe
  // a half-typed note. Deliberately outside renderHero(): the allergen
  // filter calls renderHero() directly on its own (applyAllergenFilter()),
  // and toggling it shouldn't also re-trigger the symptom card.
  const symptomEl = document.getElementById('symptomSection');
  if (symptomEl.style.display === 'none' || state.symptomDay !== localDateStr()) renderSymptomSection();
  symptomEl.style.display = 'block';

  // ── Pollen list ──
  const sortedPollen = [...POLLEN].sort((a, b) => {
    const aE = dayData.pollens[a.key];
    const bE = dayData.pollens[b.key];
    if (!aE && !bE) return 0; if (!aE) return 1; if (!bE) return -1;
    return LEVELS.indexOf(bE.level) - LEVELS.indexOf(aE.level);
  });

  const active = sortedPollen.filter(p => dayData.pollens[p.key] && dayData.pollens[p.key].level !== 'none');
  const noFlight = sortedPollen.filter(p => dayData.pollens[p.key]?.level === 'none');
  const unknown = sortedPollen.filter(p => dayData.pollens[p.key] == null);
  // POLLEN[].season has existed since the first version of this app but
  // was never read — split "kein Flug" into "in season but currently
  // zero" vs. "outside its season entirely" instead of lumping both
  // together, since they mean different things.
  const noFlightInSeason    = noFlight.filter(p => isInSeason(p.key, dayData.date));
  const noFlightOutOfSeason = noFlight.filter(p => !isInSeason(p.key, dayData.date));

  const wrap = document.createElement('div');

  const lh = document.createElement('div');
  lh.className = 'section-heading';
  lh.innerHTML = '<h2 class="list-head">Pollenarten</h2><a class="filter-link" href="#allergenSettings">Meine Allergene <span aria-hidden="true">›</span></a>';
  wrap.className = 'pollen-card';
  wrap.appendChild(lh);

  const list = document.createElement('div');
  list.className = 'pollen-list';

  for (const p of active) {
    const entry = dayData.pollens[p.key];
    const isSelected = p.key === state.selectedPollen;
    const row = document.createElement('div');
    row.className = `p-row l-${entry.level}` + (isSelected ? ' selected' : '') + (isMine(p.key) ? '' : ' not-mine');
    const disp = pollenDisplay(entry); // same source as entry.level — see pollenDisplay()
    row.style.setProperty('--pct', `${disp.pct ?? 0}%`);
    const valueHtml = `${disp.value}<span class="u">${disp.unit}</span>`;
    row.innerHTML = `
      <div class="p-name">${pollenIconHtml(p.key)}<span class="p-copy"><span class="p-title">${p.name}</span><span class="p-source">${SOURCE_SHORT[entry.source]}</span></span></div>
      <div class="p-track"><div class="p-fill"></div></div>
      <div class="p-val"><span class="p-category">${LEVEL_SHORT[entry.level]}</span><span class="p-measurement">${valueHtml}</span></div>`;
    const sourceDetail = row.querySelector('.p-source');
    if (entry.source === 'lgl') {
      sourceDetail.textContent += ' · ' + new Date(entry.timestamp).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });
    } else if (entry.source === 'om' && Number.isInteger(entry.sampleCount) && entry.sampleCount < (entry.expectedSamples ?? 24)) {
      sourceDetail.textContent += ' · Teilwerte';
    }
    sourceDetail.title = fmtDataTimestamp(entry.timestamp);
    // Tappable: shows this pollen's own history in the trend section
    // below instead of the overall level, if history is available.
    row.dataset.pollen = p.key;
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    row.setAttribute('aria-pressed', String(isSelected));
    row.setAttribute('aria-label', `${p.name}: ${LEVEL_SHORT[entry.level]}, ${disp.value} ${disp.unit}, ${sourceDetail.textContent}. Verlauf ${isSelected ? 'ausblenden' : 'anzeigen'}`);
    list.appendChild(row);
  }

  // Each name gets its own element so applyAllergenFilter() can fade
  // non-selected ones individually, same as the rows above.
  const npItems = pollens => pollens
    .map(p => {
      const entry = dayData.pollens[p.key];
      const provenance = entry ? ` <small class="np-source">(${SOURCE_SHORT[entry.source]}${entry.source === 'om' && entry.sampleCount < (entry.expectedSamples ?? 24) ? ' · Teilwerte' : ''})</small>` : '';
      return `<span class="np-item${isMine(p.key) ? '' : ' not-mine'}" data-pollen="${p.key}">${pollenIconHtml(p.key, 'sm')}${p.name}${provenance}</span>`;
    })
    .join('');

  if (!active.length) {
    const empty = document.createElement('div');
    empty.className = 'quiet-empty';
    empty.innerHTML = '<strong>Gerade fliegen keine Pollen</strong><span>Alle verfügbaren Arten liegen bei „Kaum“.</span>';
    list.appendChild(empty);
  }

  if (noFlightInSeason.length > 0) {
    const nf = document.createElement('div');
    nf.className = 'no-pollen';
    nf.innerHTML = `
      <span class="np-label">Kein Flug</span>
      <span class="np-list">${npItems(noFlightInSeason)}</span>`;
    list.appendChild(nf);
  }

  if (noFlightOutOfSeason.length > 0) {
    const nf = document.createElement('div');
    nf.className = 'no-pollen';
    nf.innerHTML = `
      <span class="np-label">Außerhalb der Saison</span>
      <span class="np-list">${npItems(noFlightOutOfSeason)}</span>`;
    list.appendChild(nf);
  }

  if (unknown.length) {
    const missing = document.createElement('div');
    missing.className = 'no-pollen missing-pollen';
    missing.innerHTML = `<span class="np-label">Keine Daten</span><span class="np-list">${npItems(unknown)}</span>`;
    list.appendChild(missing);
  }
  wrap.appendChild(list);

  const sl = document.createElement('div');
  sl.className = 'stand-line';
  if (state.cachedView) {
    const notice = document.createElement('p');
    notice.className = 'data-notice';
    notice.textContent = state.dataFetchedAt != null
      ? `Zwischengespeicherte Ansicht · letzter erfolgreicher Abruf: ${fmtDataTimestamp(new Date(state.dataFetchedAt).toISOString())}. Abgelaufene Werte werden ausgeblendet.`
      : 'Zwischengespeicherte Ansicht · Aktualität nicht belegt; veraltete Werte werden ausgeblendet.';
    sl.appendChild(notice);
  }
  for (const [source, timestamps] of usedSources) {
    const times = [...timestamps].sort();
    const p = document.createElement('p');
    const start = fmtDataTimestamp(times[0]), end = fmtDataTimestamp(times.at(-1));
    const range = start === end ? end : `${start} – ${end}`;
    const label = source === 'lgl' ? 'Messung bis' : source === 'dwd' ? 'Prognose vom' : 'Modellwerte abgerufen';
    p.textContent = `${SOURCE_LABELS[source]} · ${label}: ${range}`;
    sl.appendChild(p);
  }
  if (usedSources.has('lgl')) {
    const note = document.createElement('p');
    note.append('Messdaten: ');
    const link = document.createElement('a');
    link.href = 'https://epin.lgl.bayern.de/schnittstelle';
    link.textContent = 'Bayerisches Landesamt für Gesundheit und Lebensmittelsicherheit (ePIN)';
    note.append(link, '. Tagesmaximum und Kategorien von der App berechnet.');
    sl.appendChild(note);
  }
  if (usedSources.has('om')) {
    const note = document.createElement('p');
    const link = document.createElement('a');
    link.href = 'https://open-meteo.com/en/docs/air-quality-api';
    link.textContent = 'Open-Meteo / CAMS ENSEMBLE';
    note.append(link, ': Modelllaufzeit nicht bekannt. Teilwerte können das Tagesmaximum unterschätzen; Tagesmaximum und Kategorien von der App berechnet.');
    sl.appendChild(note);
  }
  const unavailable = Object.entries(state.sourceStates).filter(([source, status]) =>
    status !== 'available' && (source !== 'lgl' || dayData.date === berlinDateStr()) && SOURCE_LABELS[source]);
  if (unavailable.length) {
    const note = document.createElement('p');
    note.className = 'data-notice';
    note.textContent = unavailable.map(([source, status]) => `${SOURCE_LABELS[source]}: ${status === 'unavailable' ? 'nicht erreichbar' : 'keine aktuellen/verwertbaren Werte'}`).join(' · ')
      + (usedSources.size ? '. Verfügbare Alternativquellen werden angezeigt.' : '.');
    sl.appendChild(note);
  }
  if (!usedSources.size) {
    const note = document.createElement('p');
    note.textContent = 'Für diesen Tag liegen keine aktuellen Pollendaten vor.';
    sl.appendChild(note);
  }
  // Keep the actual source warning/cache information visible. Expand only
  // detailed provenance; remember disclosure state during background updates.
  const sourceDetails = document.createElement('details');
  sourceDetails.className = 'source-details';
  sourceDetails.open = document.querySelector('#content .source-details')?.open ?? false;
  const sourceSummary = document.createElement('summary');
  sourceSummary.textContent = 'Datenquellen & Aktualität';
  sourceDetails.appendChild(sourceSummary);
  for (const paragraph of [...sl.children]) {
    if (!paragraph.classList.contains('data-notice')) sourceDetails.appendChild(paragraph);
  }
  sl.appendChild(sourceDetails);
  wrap.appendChild(sl);

  const shareBtn = document.createElement('button');
  shareBtn.type = 'button';
  shareBtn.className = 'share-btn';
  shareBtn.id = 'shareBtn';
  shareBtn.textContent = 'Teilen';
  // Computed at click time, not captured here — the allergen selection
  // can change after this render without rebuilding this button.
  shareBtn.addEventListener('click', () => {
    const { overall, dominant, domIdx } = daySummary(dayData);
    shareToday(dayData, overall, dominant, domIdx);
  });
  const actions = document.createElement('div');
  actions.className = 'pollen-actions';
  actions.appendChild(shareBtn);
  wrap.appendChild(actions);

  document.getElementById('content').replaceChildren(wrap);
}

// Uses the Web Share API where available (incl. iOS Safari/PWA — this is
// a direct click handler, so it counts as a user gesture); falls back to
// copying the text to the clipboard on desktop browsers without it.
async function shareToday(dayData, overall, dominant, domIdx) {
  const locName = document.getElementById('locationName').textContent || 'meinem Standort';
  const dominantText = dominant && domIdx > 0 ? ` Hauptbelastung: ${dominant.name}.` : '';
  const { available, total } = pollenCoverage(dayData.pollens, state.allergens);
  const text = `Pollenflug ${fmtDate(dayData.date)} in ${locName}: ${overall ? SUMMARY_DE[overall] : 'Keine aktuellen Daten'}.${dominantText} (${available}/${total} Pollenarten verfügbar${state.cachedView ? ', zwischengespeichert' : ''}).`;
  const url = 'https://pollen-check.netlify.app/';
  const btn = document.getElementById('shareBtn');

  if (navigator.share) {
    try {
      await navigator.share({ title: 'Pollenflug', text, url });
    } catch {
      // User cancelled the share sheet, or the platform rejected this
      // combination of fields — neither is worth surfacing as an error.
    }
    return;
  }

  try {
    await navigator.clipboard.writeText(`${text} ${url}`);
    announce('In die Zwischenablage kopiert');
    if (btn) {
      const original = btn.textContent;
      btn.textContent = 'Kopiert!';
      setTimeout(() => { if (btn.isConnected) btn.textContent = original; }, 1500);
    }
  } catch {
    announce('Teilen ist auf diesem Gerät nicht möglich');
  }
}

// ─── Tabs & date labels ───────────────────────────────────────────────────────
// Rebuilds the whole day-tabs strip from state.data (up to 7 days now that
// Open-Meteo is asked for a week — DWD/LGL still only ever cover the
// first 1-3, the rest fall back to Open-Meteo-only via buildDays()).
// Called whenever state.data changes; NOT from render(), which runs on
// every tab click too and would otherwise rebuild all 7 buttons just to
// toggle which one is active (syncTabs() already handles that in place).
export function renderDayTabs() {
  const nav = document.getElementById('dayTabs');
  if (!nav) return;
  const days = state.data ?? [];
  const previousScroll = nav.scrollLeft;
  const range = document.getElementById('forecastRange');
  range.textContent = days.length ? days.length + (days.length === 1 ? ' Tag' : ' Tage') : 'Wird geladen';
  const count = Math.max(days.length, 3); // at least 3 while loading / on first paint
  const frag = document.createDocumentFragment();
  for (let i = 0; i < count; i++) {
    const dateStr = days[i]?.date;
    const d = dateStr ? new Date(dateStr + 'T12:00:00') : (() => {
      const fallback = new Date();
      fallback.setDate(fallback.getDate() + i);
      return fallback;
    })();
    const label = i === 0 ? 'Heute'
      : i === 1 ? 'Morgen'
      : d.toLocaleDateString('de-DE', { weekday: 'short' }).replace(/\.$/, '');

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'day-tab' + (i === state.selectedDay ? ' active' : '');
    btn.dataset.day = String(i);
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(i === state.selectedDay));
    const level = days[i] ? daySummary(days[i]).overall : null;
    const short = LEVEL_SHORT[level] ?? 'Keine Daten';
    btn.innerHTML = `<span class="tab-day">${label}</span><span class="tab-date">${d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })}</span><span class="tab-chart" aria-hidden="true"><span class="tab-bar l-${level ?? 'unknown'}"></span></span><span class="tab-dot l-${level ?? 'unknown'}" aria-hidden="true"></span><span class="tab-level l-${level ?? 'unknown'}">${short}</span>`;
    btn.setAttribute('aria-label', label + ', ' + d.toLocaleDateString('de-DE') + ', ' + (SUMMARY_DE[level] ?? 'Keine Daten'));
    btn.disabled = !days[i];
    frag.appendChild(btn);
  }
  nav.replaceChildren(frag);
  nav.scrollLeft = previousScroll;
}

export function syncTabs() {
  document.querySelectorAll('.day-tab').forEach(t => {
    const isActive = parseInt(t.dataset.day) === state.selectedDay;
    t.classList.toggle('active', isActive);
    t.setAttribute('aria-selected', String(isActive));
  });
}
