import PollenLogic from '../../pollen-logic.js';

const { POLLEN, extractDWDDays, processOM, processLGL, buildDays, nearestLglStation } = PollenLogic;

const DWD_URL = 'https://opendata.dwd.de/climate_environment/health/alerts/s31fg.json';
const LGL_URL = 'https://epin.lgl.bayern.de/api/measurements';

// The client fetches DWD/LGL through Netlify redirects to dodge browser
// CORS; a server-side function has no such restriction and can hit the
// real APIs directly.

// "Today" per the real German calendar date, independent of whatever
// timezone this function happens to execute in (Netlify's Node runtime is
// typically UTC) — same reasoning as the DWD-staleness fix in the client.
function todayBerlin() {
  const ymd = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
  const [y, m, d] = ymd.split('-').map(Number);
  return { dateStr: ymd, referenceDate: new Date(y, m - 1, d, 12) };
}

async function fetchJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(4500) });
  if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  return r.json();
}

// Fetches + merges today's pollen data for one location, the same way the
// client's loadData() does, minus anything UI-specific (caching and UI state. Each upstream fetch has a short timeout to
// protect the scheduled invocation budget).
export async function fetchTodayPollens(location) {
  const { dateStr, referenceDate } = todayBerlin();
  const { lat, lon, country, dwd } = location;
  // Recomputed from the forecast coordinates. A stored `location.lgl` can
  // be a station tens of kilometres from the point (old subscriptions, or
  // a city whose nearest monitor isn't actually near).
  const lglId = nearestLglStation(lat, lon)?.id ?? null;

  const omVars = POLLEN.filter((p) => p.om).map((p) => p.om).join(',');
  const omUrl = `https://air-quality-api.open-meteo.com/v1/air-quality`
    + `?latitude=${lat}&longitude=${lon}&hourly=${omVars}&timezone=auto&forecast_days=3`;

  const omPromise = fetchJson(omUrl).then(processOM).catch(() => null);

  const dwdPromise = (country === 'DE' && dwd != null)
    ? fetchJson(DWD_URL).then((raw) => extractDWDDays(raw, dwd, referenceDate)).catch(() => null)
    : Promise.resolve(null);

  const lglPromise = lglId
    ? fetchJson(LGL_URL).then((raw) => processLGL(raw, lglId)).catch(() => null)
    : Promise.resolve(null);

  const [omResult, dwdResult, lglResult] = await Promise.all([omPromise, dwdPromise, lglPromise]);

  // Align each source to the actual Berlin date (never substitute tomorrow).
  const dwdToday = dwdResult?.days?.find((day) => day.date === dateStr);
  const omToday = omResult?.find((day) => day.date === dateStr);
  const lglToday = lglResult?.dataDate &&
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date(lglResult.dataDate)) === dateStr
    ? lglResult.data : null;
  const [today] = buildDays([dwdToday], [omToday], lglToday);
  if (!Object.values(today.pollens).some(Boolean)) throw new Error('No current pollen data');
  return { dateStr, pollens: today.pollens };
}

export function locationSignature(loc) {
  return `${loc.lat.toFixed(2)},${loc.lon.toFixed(2)}`;
}
