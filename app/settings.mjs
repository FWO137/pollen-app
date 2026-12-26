import { POLLEN } from './logic.mjs';
import { state, isMine } from './state.mjs';
import { renderHero, renderDayTabs } from './ui/forecast.mjs';
import { renderTrendView } from './ui/trend.mjs';
import { syncPushSubscription } from './push.mjs';

// ─── Theme toggle ────────────────────────────────────────────────────────────
const THEME_KEY    = 'pollenTheme';
const THEME_LABELS = { system: 'Automatisch', light: 'Hell', dark: 'Dunkel' };
const THEME_ORDER  = ['system', 'light', 'dark'];

function applyTheme(theme) {
  if (theme === 'light' || theme === 'dark') {
    document.documentElement.setAttribute('data-theme', theme);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    if (theme === 'light' || theme === 'dark') meta.content = theme === 'light' ? '#F4F6F2' : '#0F1A18';
    else meta.content = meta.getAttribute('media')?.includes('dark') ? '#0F1A18' : '#F4F6F2';
  }
  const label = document.getElementById('themeToggleLabel');
  if (label) label.textContent = THEME_LABELS[theme] ?? THEME_LABELS.system;
}

export function initTheme() {
  let saved = 'system';
  try { saved = localStorage.getItem(THEME_KEY) || 'system'; } catch {}
  applyTheme(saved);
  document.getElementById('themeToggle')?.addEventListener('click', () => {
    let current = 'system';
    try { current = localStorage.getItem(THEME_KEY) || 'system'; } catch {}
    const next = THEME_ORDER[(THEME_ORDER.indexOf(current) + 1) % THEME_ORDER.length];
    try { localStorage.setItem(THEME_KEY, next); } catch {}
    applyTheme(next);
  });
}

// ─── Meine Allergene ─────────────────────────────────────────────────────────
// Stored as a JSON array of POLLEN keys. No saved value (the default) =
// no filter at all, so existing users see exactly what they saw before
// until they actively opt in. Selecting everything again also clears the
// key rather than saving a full list, so it's truly back to "no filter".
const ALLERGENS_KEY = 'pollenAllergens';

function loadAllergens() {
  try {
    const keys = JSON.parse(localStorage.getItem(ALLERGENS_KEY));
    if (!Array.isArray(keys)) return null;
    // localStorage is an external boundary — drop anything that isn't
    // (or is no longer) a known pollen key.
    const valid = POLLEN.map(p => p.key).filter(k => keys.includes(k));
    return valid.length > 0 && valid.length < POLLEN.length ? valid : null;
  } catch {
    return null;
  }
}

function saveAllergens(keys) {
  try {
    if (keys) localStorage.setItem(ALLERGENS_KEY, JSON.stringify(keys));
    else localStorage.removeItem(ALLERGENS_KEY);
  } catch {}
}

function syncAllergenUI() {
  const selected = state.allergens ?? POLLEN.map(p => p.key);
  document.querySelectorAll('#allergenList input').forEach(input => {
    input.checked = selected.includes(input.value);
    // At least one has to stay selected — an empty selection would just
    // be "no filter" again, which reads as the last tap being ignored.
    input.disabled = input.checked && selected.length === 1;
  });
  const label = document.getElementById('allergenSummary');
  if (label) label.textContent = state.allergens ? `${state.allergens.length} von ${POLLEN.length}` : 'Alle';
}

// Applies the current selection to what's already on screen: flips the
// not-mine class on existing list entries (no re-render, so no re-played
// row animations) and recomputes only the hero/glow from the new subset.
function applyAllergenFilter() {
  document.querySelectorAll('#content [data-pollen]').forEach(el => {
    el.classList.toggle('not-mine', !isMine(el.dataset.pollen));
  });
  const dayData = state.data?.[state.selectedDay];
  renderDayTabs();
  if (dayData && document.querySelector('#content .pollen-list')) renderHero(dayData);
}

export function initAllergens() {
  state.allergens = loadAllergens();
  const list = document.getElementById('allergenList');
  if (!list) return;
  for (const p of POLLEN) {
    const label = document.createElement('label');
    label.className = 'allergen-opt';
    label.innerHTML = `<input type="checkbox" value="${p.key}"><span>${p.name}</span>`;
    list.appendChild(label);
  }
  syncAllergenUI();
  list.addEventListener('change', () => {
    const keys = [...list.querySelectorAll('input:checked')].map(i => i.value);
    state.allergens = keys.length > 0 && keys.length < POLLEN.length ? keys : null;
    saveAllergens(state.allergens);
    syncAllergenUI();
    applyAllergenFilter();
    renderTrendView();
    syncPushSubscription();
  });
}
