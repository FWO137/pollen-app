import PollenLogic from '../../pollen-logic.js';

const { POLLEN, prepareForecast, nearestLglStation } = PollenLogic;
const DWD_URL = 'https://opendata.dwd.de/climate_environment/health/alerts/s31fg.json';
const LGL_URL = 'https://epin.lgl.bayern.de/api/measurements';

async function fetchJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(4500), cache: 'no-store' });
  if (!r.ok) throw new Error('Upstream pollen request failed: ' + r.status);
  return r.json();
}

// Same source freshness/validation/merge policy as the browser. The
// scheduler never falls back to the wrong date or invalid measurements.
export async function fetchTodayPollens(location, { rawSources = new Map() } = {}) {
  const sharedFetch = (url) => {
    if (!rawSources.has(url)) rawSources.set(url, fetchJson(url).catch(() => null));
    return rawSources.get(url);
  };
  const { lat, lon, country, dwd } = location;
  const dwdRegion = country === 'DE' ? dwd ?? null : null;
  const stationId = nearestLglStation(lat, lon)?.id ?? null;
  const omVars = POLLEN.filter((p) => p.om).map((p) => p.om).join(',');
  const omUrl = 'https://air-quality-api.open-meteo.com/v1/air-quality'
    + `?latitude=${lat}&longitude=${lon}&hourly=${omVars}&timezone=Europe%2FBerlin&timeformat=unixtime&forecast_days=3`;

  const [rawOM, rawDwd, rawLgl] = await Promise.all([
    fetchJson(omUrl).catch(() => null),
    dwdRegion != null ? sharedFetch(DWD_URL) : null,
    stationId ? sharedFetch(LGL_URL) : null,
  ]);

  const referenceDate = new Date();
  const { days, sourceStates } = prepareForecast({ rawOM, rawDwd, rawLgl, dwdRegion, stationId, referenceDate });
  const today = days[0];
  if (!Object.values(today.pollens).some(Boolean)) throw Object.assign(new Error('No current pollen data'), { code: 'NO_CURRENT_DATA', sourceStates });
  return { dateStr: today.date, pollens: today.pollens, sourceStates, recordedAt: referenceDate.toISOString() };
}

export function locationSignature(loc) {
  return `${loc.lat.toFixed(2)},${loc.lon.toFixed(2)}`;
}
