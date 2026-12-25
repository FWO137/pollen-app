import { LOCATIONS, SNAP_MAX_KM, nearestLglStation } from './logic.mjs';

export const state = {
  locationKey:    'munich',
  locationSource: 'gps', // 'manual' keeps a picked city; 'gps' may refresh the fix in the background
  lglStationName: null,  // ePIN monitor actually used for this forecast point, for the source line
  selectedDay:    0,
  data:           null,
  customCoords:   null,
  sourceStates:   {},
  dataFetchedAt:  null,
  dataLocationKey: null,
  cachedView:     false,
  snapDistanceKm: null,
  history:        null, // calendar-day samples for the current location
  trendDays:      7,
  trendDate:      null,
  selectedPollen: null, // pollen key whose own history the trend section shows, or null for the overall trend
  rainByDate:     null, // { [date]: precipitation_sum in mm }, last fetched by loadData(); null until it succeeds
  symptoms:       [],   // symptom diary entries [{ date, severity, note }], oldest first — see loadSymptoms()
  symptomEditing: false, // true while today's already-saved entry is reopened for editing
  symptomDay:     null, // local date the diary card was last rendered for (midnight rollover check)
  allergens:      null, // "Meine Allergene": array of POLLEN keys, or null = no filter (all pollens, the default)
};

export function currentLoc() {
  const snapped = LOCATIONS[state.locationKey];
  const lat = state.customCoords?.lat ?? snapped?.lat;
  const lon = state.customCoords?.lon ?? snapped?.lon;
  if (lat == null || lon == null) return snapped;
  const tooFar = state.snapDistanceKm != null && state.snapDistanceKm > SNAP_MAX_KM;
  // ePIN only if a monitor is actually near this point. The city table's
  // lgl id is not consulted — several of those pairings are 50–70 km off.
  const station = nearestLglStation(lat, lon);
  const lgl = station?.id ?? null;
  const lglName = station?.name ?? null;
  if (state.customCoords) {
    return {
      lat, lon,
      country: snapped?.country ?? 'DE',
      dwd: tooFar ? null : snapped?.dwd ?? null,
      lgl, lglName,
    };
  }
  return { ...snapped, lgl, lglName };
}

export function forecastLocationKey(loc) {
  if (!loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lon)) return null;
  return `${loc.lat.toFixed(2)},${loc.lon.toFixed(2)}|${loc.dwd ?? ''}|${loc.lgl ?? ''}`;
}

export function hasForecastData(days) {
  return days?.some(day => Object.values(day.pollens).some(Boolean));
}

export function isMine(pollenKey) {
  return !state.allergens || state.allergens.includes(pollenKey);
}
