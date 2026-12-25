import { POLLEN, SUMMARY_DE, SYMPTOM_LABELS_DE, HISTORY_RANGES, berlinDateStr,
  mergeSymptomsWithHistory, pollenDisplay, pollenCoverage, overallLevel, fmtDataTimestamp } from '../logic.mjs';
import { state } from '../state.mjs';
import { render } from './forecast.mjs';

const SOURCE = { lgl: 'ePIN Messung', dwd: 'DWD Prognose', om: 'Open-Meteo Modell' };

function pollenForDay(day, pollenDef) {
  if (!day) return { level: null, text: 'Keine Pollendaten' };
  const time = day.recordedAt ? ' · Abruf: ' + fmtDataTimestamp(day.recordedAt) : ' · Abrufzeit nicht dokumentiert';
  if (pollenDef) {
    const entry = day.pollens?.[pollenDef.key];
    const disp = pollenDisplay(entry);
    const sourceTime = entry?.timestamp ? ' · ' + (entry.source === 'lgl' ? 'Messung bis' : entry.source === 'dwd' ? 'Prognose vom' : 'Modell abgerufen') + ': ' + fmtDataTimestamp(entry.timestamp) : '';
    const partial = entry?.source === 'om' && Number.isInteger(entry.sampleCount) && entry.sampleCount < (entry.expectedSamples ?? 24) ? ' · Teilwerte' : '';
    return disp ? { level: entry.level, text: `${disp.value} ${disp.unit} · ${SOURCE[entry.source]}${partial}${sourceTime}${time}` }
      : { level: null, text: 'Keine Daten für ' + pollenDef.name };
  }
  const coverage = pollenCoverage(day.pollens, state.allergens);
  if (!coverage.available) return { level: null, text: 'Keine Daten zu deinen ausgewählten Pollenarten' };
  const level = overallLevel(day.pollens, state.allergens);
  const sources = [...new Set(Object.entries(day.pollens).filter(([key, entry]) => entry && (!state.allergens || state.allergens.includes(key))).map(([, entry]) => SOURCE[entry.source]))];
  return { level, text: `${SUMMARY_DE[level]} · ${coverage.available}/${coverage.total} Pollenarten verfügbar · ${sources.join(' / ')}${time}` };
}

// Calendar history is intentionally independent of the forecast tabs.
// A gap is an unknown day, not a confirmed zero. Long ranges scroll inside
// the component; the user's daily symptom notes stay on the device.
export function renderTrendView() {
  const section = document.getElementById('trendSection');
  if (!section) return;
  const today = berlinDateStr();
  const range = state.trendDays;
  const days = mergeSymptomsWithHistory(state.history, state.symptoms, today, range);
  const showSymptoms = days.some(d => d.symptom);
  const showPollen = days.some(d => d.pollen);
  const pollenDef = state.selectedPollen ? POLLEN.find(p => p.key === state.selectedPollen) : null;
  const oldScroll = section.querySelector('.trend-scroll');
  const oldRange = oldScroll?.dataset.range;
  const oldOffset = oldScroll ? oldScroll.scrollWidth - oldScroll.clientWidth - oldScroll.scrollLeft : 0;
  const previouslyFocused = section.contains(document.activeElement) ? document.activeElement?.dataset : null;
  const wrap = document.createElement('div');
  wrap.className = 'trend-wrap';

  const labelRow = document.createElement('div');
  labelRow.className = 'trend-label-row';
  const label = document.createElement('div');
  label.className = 'trend-label';
  label.textContent = pollenDef ? `Verlauf: ${pollenDef.name}` : state.allergens ? 'Verlauf · Meine Allergene' : 'Verlauf';
  labelRow.appendChild(label);
  if (pollenDef) {
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'trend-clear';
    clear.textContent = 'Alle';
    clear.setAttribute('aria-label', 'Gesamtverlauf anzeigen');
    clear.addEventListener('click', () => {
      state.selectedPollen = null;
      render();
      renderTrendView();
    });
    labelRow.appendChild(clear);
  }
  wrap.appendChild(labelRow);

  const filters = document.createElement('div');
  filters.className = 'trend-ranges';
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', 'Verlaufszeitraum');
  for (const n of HISTORY_RANGES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.range = String(n);
    btn.textContent = n + ' Tage';
    btn.setAttribute('aria-pressed', String(n === range));
    btn.addEventListener('click', () => {
      state.trendDays = n;
      state.trendDate = null;
      renderTrendView();
      section.querySelector(`.trend-ranges [data-range="${n}"]`)?.focus({ preventScroll: true });
    });
    filters.appendChild(btn);
  }
  wrap.appendChild(filters);

  if (!showPollen && !showSymptoms) {
    const empty = document.createElement('p');
    empty.className = 'trend-empty';
    empty.textContent = 'Noch kein Verlauf für diesen Zeitraum. Tagesstände werden beim Öffnen der App gesammelt – auch ohne Benachrichtigungen.';
    wrap.appendChild(empty);
  } else {
    const scroll = document.createElement('div');
    scroll.className = 'trend-scroll';
    scroll.dataset.range = String(range);
    scroll.setAttribute('role', 'region');
    scroll.setAttribute('aria-label', 'Tagesverlauf, horizontal scrollbar');
    scroll.tabIndex = 0;
    const row = document.createElement('div');
    row.className = 'trend-row';
    const detail = document.createElement('p');
    detail.className = 'trend-detail';
    detail.setAttribute('aria-live', 'polite');
    let activeButton = null;
    const activeDate = days.some(d => d.date === state.trendDate) ? state.trendDate : today;

    for (const { date, pollen: day, symptom } of days) {
      const d = document.createElement('button');
      d.type = 'button';
      d.className = 'trend-day';
      d.dataset.date = date;
      d.setAttribute('aria-pressed', 'false');
      const dateLabel = new Date(date + 'T12:00:00Z').toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit' });
      const symptomText = symptom
        ? `Symptome: ${SYMPTOM_LABELS_DE[symptom.severity]}${symptom.note ? ' – ' + symptom.note : ''}`
        : 'Keine Symptomeingabe';
      const pollen = pollenForDay(day, pollenDef);
      const description = `${dateLabel} · ${pollen.text}${showSymptoms ? ' · ' + symptomText : ''}`;
      d.setAttribute('aria-label', description);
      d.title = description;

      const barTrack = document.createElement('span');
      barTrack.className = 'trend-bar-track';
      const dot = document.createElement('span');
      dot.className = `trend-dot ${pollen.level ? 'l-' + pollen.level : 'unknown'}`;
      dot.title = pollen.text;
      dot.setAttribute('aria-hidden', 'true');
      barTrack.appendChild(dot);
      d.appendChild(barTrack);

      if (showSymptoms) {
        const mark = document.createElement('span');
        mark.className = `sym-dot ${symptom ? 's-' + symptom.severity : 'unknown'}`;
        mark.title = symptomText;
        mark.setAttribute('aria-hidden', 'true');
        d.appendChild(mark);
      }

      const dateEl = document.createElement('span');
      dateEl.className = 'trend-date' + (date === today ? ' today' : '');
      dateEl.textContent = dateLabel;
      d.appendChild(dateEl);
      const select = () => {
        activeButton?.setAttribute('aria-pressed', 'false');
        d.setAttribute('aria-pressed', 'true');
        activeButton = d;
        state.trendDate = date;
        detail.textContent = description;
      };
      d.addEventListener('click', select);
      if (date === activeDate) select();
      row.appendChild(d);
    }
    scroll.appendChild(row);
    wrap.appendChild(scroll);
    wrap.appendChild(detail);
    const legend = document.createElement('div');
    legend.className = 'trend-legend';
    legend.innerHTML = (showSymptoms ? '<span class="legend-mark sq" aria-hidden="true"></span>Deine Symptome <span class="hero-sep"></span>' : '')
      + '<span class="legend-mark" aria-hidden="true"></span>Pollen <span class="hero-sep"></span><span class="legend-mark unknown" aria-hidden="true"></span>Keine Daten';
    wrap.appendChild(legend);
  }
  const hint = document.createElement('p');
  hint.className = 'trend-hint';
  hint.textContent = 'Tagesstände, keine lückenlose Messreihe. Für fest hinterlegte Städte wird auch automatisch gesammelt. Deine Symptome bleiben auf diesem Gerät und sind nicht ortsgebunden.';
  wrap.appendChild(hint);
  section.replaceChildren(wrap);
  const scroll = wrap.querySelector('.trend-scroll');
  if (scroll) scroll.scrollLeft = scroll.scrollWidth - scroll.clientWidth - (oldRange === String(range) ? Math.max(0, oldOffset) : 0);
  // A background fetch must not steal keyboard focus from the range/day.
  const focus = previouslyFocused?.date ? wrap.querySelector(`.trend-day[data-date="${previouslyFocused.date}"]`)
    : previouslyFocused?.range ? wrap.querySelector(`.trend-ranges [data-range="${previouslyFocused.range}"]`) : null;
  focus?.focus({ preventScroll: true });
}
