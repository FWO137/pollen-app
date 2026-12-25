// Pure data logic for the Pollenflug app: location/pollen tables, unit
// conversion & threshold mapping for each data source, and day-merging.
// No DOM, no fetch — safe to load in a browser <script> tag (attaches to
// `window.PollenLogic`) or `require()`/`import` from a Node test file.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PollenLogic = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ─── Locations ───────────────────────────────────────────────────────────────
  const LOCATIONS = {
    pfarrkirchen: { name: 'Pfarrkirchen', lat: 48.4320, lon: 12.9386, country: 'DE', dwd: 122, lgl: 'DEALTO' },
    munich:       { name: 'München',      lat: 48.1351, lon: 11.5820, country: 'DE', dwd: 121, lgl: 'DEMUNC' },
    nuremberg:    { name: 'Nürnberg',     lat: 49.4521, lon: 11.0767, country: 'DE', dwd: 123, lgl: 'DEFEUC' },
    augsburg:     { name: 'Augsburg',     lat: 48.3705, lon: 10.8978, country: 'DE', dwd: 121, lgl: 'DEMIND' },
    ingolstadt:   { name: 'Ingolstadt',   lat: 48.7665, lon: 11.4258, country: 'DE', dwd: 121, lgl: 'DEMUNC' },
    regensburg:   { name: 'Regensburg',   lat: 49.0134, lon: 12.1016, country: 'DE', dwd: 123, lgl: 'DEVIEC' },
    stuttgart:    { name: 'Stuttgart',    lat: 48.7758, lon:  9.1829, country: 'DE', dwd: 112, lgl: null     },
    freiburg:     { name: 'Freiburg',     lat: 47.9990, lon:  7.8421, country: 'DE', dwd: 111, lgl: null     },
    ulm:          { name: 'Ulm',          lat: 48.4011, lon:  9.9876, country: 'DE', dwd: 112, lgl: 'DEMIND' },
    constance:    { name: 'Konstanz',     lat: 47.6631, lon:  9.1756, country: 'DE', dwd: 112, lgl: null     },
    vienna:       { name: 'Wien',         lat: 48.2082, lon: 16.3738, country: 'AT', dwd: null, lgl: null    },
    salzburg:     { name: 'Salzburg',     lat: 47.8095, lon: 13.0550, country: 'AT', dwd: null, lgl: null    },
    innsbruck:    { name: 'Innsbruck',    lat: 47.2692, lon: 11.4041, country: 'AT', dwd: null, lgl: null    },
    graz:         { name: 'Graz',         lat: 47.0707, lon: 15.4395, country: 'AT', dwd: null, lgl: null    },
    linz:         { name: 'Linz',         lat: 48.3069, lon: 14.2858, country: 'AT', dwd: null, lgl: null    },
    klagenfurt:   { name: 'Klagenfurt',   lat: 46.6228, lon: 14.3051, country: 'AT', dwd: null, lgl: null    },
    bregenz:      { name: 'Bregenz',      lat: 47.5031, lon:  9.7471, country: 'AT', dwd: null, lgl: null    },
  };

  // ─── Pollen types ────────────────────────────────────────────────────────────
  const POLLEN = [
    { key: 'hazel',   name: 'Hasel',    en: 'Hazel',   season: 'Jan – Mär', icon: '🌰', dwd: 'Hasel',    om: null              },
    { key: 'alder',   name: 'Erle',     en: 'Alder',   season: 'Jan – Apr', icon: '🌳', dwd: 'Erle',     om: 'alder_pollen'    },
    { key: 'ash',     name: 'Esche',    en: 'Ash',     season: 'Mär – Mai', icon: '🌿', dwd: 'Esche',    om: null              },
    { key: 'birch',   name: 'Birke',    en: 'Birch',   season: 'Apr – Mai', icon: '🌲', dwd: 'Birke',    om: 'birch_pollen'    },
    { key: 'plane',   name: 'Platane',  en: 'Plane',   season: 'Apr – Mai', icon: '🌴', dwd: null,       om: null              },
    { key: 'olive',   name: 'Olive',    en: 'Olive',   season: 'Mai – Jun', icon: '🫒', dwd: null,       om: 'olive_pollen'    },
    { key: 'grass',   name: 'Gräser',   en: 'Grass',   season: 'Mai – Sep', icon: '🌾', dwd: 'Graeser',  om: 'grass_pollen'    },
    { key: 'rye',     name: 'Roggen',   en: 'Rye',     season: 'Mai – Jun', icon: '🌻', dwd: 'Roggen',   om: null              },
    { key: 'mugwort', name: 'Beifuß',   en: 'Mugwort', season: 'Jul – Sep', icon: '🍃', dwd: 'Beifuss',  om: 'mugwort_pollen'  },
    { key: 'ragweed', name: 'Ambrosia', en: 'Ragweed', season: 'Aug – Okt', icon: '🌱', dwd: 'Ambrosia', om: 'ragweed_pollen'  },
  ];

  const LGL_MAP = {
    Alnus: 'alder', Betula: 'birch', Platanus: 'plane', Fraxinus: 'ash',
    Corylus: 'hazel', Poaceae: 'grass', Secale: 'rye',
    Artemisia: 'mugwort', Ambrosia: 'ragweed',
  };

  const LGL_THR = {
    Alnus:    [1,  20, 200, 1000],
    Betula:   [1,  20, 200, 1000],
    Platanus: [1,  20, 200, 1000],
    Fraxinus: [1,  20, 200, 1000],
    Corylus:  [1,  20, 200, 1000],
    Poaceae:  [1,  10, 100,  500],
    Secale:   [1,  10, 100,  500],
    Artemisia:[1,  20, 200, 1000],
    Ambrosia: [1,  10,  50,  200],
  };

  const OM_THR = {
    alder_pollen:   [15,  90,  500],
    birch_pollen:   [15,  90, 1500],
    grass_pollen:   [10,  50,  200],
    mugwort_pollen: [10,  50,  200],
    ragweed_pollen: [10,  50,  200],
    olive_pollen:   [10,  50,  200],
  };

  const DWD_MAP = {
    '0':   { level: 'none',   num: 0   },
    '0-1': { level: 'low',    num: 0.5 },
    '1':   { level: 'low',    num: 1   },
    '1-2': { level: 'medium', num: 1.5 },
    '2':   { level: 'medium', num: 2   },
    '2-3': { level: 'high',   num: 2.5 },
    '3':   { level: 'high',   num: 3   },
  };

  const LEVELS      = ['none', 'low', 'medium', 'high', 'very-high'];
  const SUMMARY_DE  = { none: 'Kaum Belastung', low: 'Geringe Belastung', medium: 'Mittlere Belastung', high: 'Hohe Belastung', 'very-high': 'Sehr hohe Belastung' };

  // Beyond this distance (km) from the nearest known city, its DWD region
  // is no longer a reasonable stand-in — fall back to Open-Meteo with the
  // real coordinates instead of misattributing a regional forecast.
  const SNAP_MAX_KM = 80;

  // ePIN monitors, coordinates from the published network table
  // (Oteros et al., the 8 electronic sites still served by
  // epin.lgl.bayern.de/api/measurements). Names are what we show in the
  // source line. A station is only used when the forecast point is within
  // LGL_MAX_KM of it — city-to-station, or the user's own fix when we have
  // GPS. 30 km keeps the monitors that actually sit on a covered anchor
  // (München 1.7, Feucht/Nürnberg 12, Altötting/Pfarrkirchen 29.5) and drops
  // the mis-assigned ones (Mindelheim is 47 km from Augsburg and 55 from Ulm,
  // Viechtach 57 from Regensburg, München 70 from Ingolstadt). 35 km would
  // also pull Garmisch onto Innsbruck (33.6), which is the wrong airshed.
  const LGL_MAX_KM = 30;
  const LGL_STATIONS = {
    DEALTO: { name: 'Altötting',              lat: 48.23, lon: 12.68 },
    DEFEUC: { name: 'Feucht',                 lat: 49.38, lon: 11.20 },
    DEGARM: { name: 'Garmisch-Partenkirchen', lat: 47.49, lon: 11.10 },
    DEHOF:  { name: 'Hof',                    lat: 50.32, lon: 11.90 },
    DEMARK: { name: 'Marktheidenfeld',        lat: 49.85, lon:  9.63 },
    DEMIND: { name: 'Mindelheim',             lat: 48.04, lon: 10.50 },
    DEMUNC: { name: 'München',                lat: 48.13, lon: 11.56 },
    DEVIEC: { name: 'Viechtach',              lat: 49.08, lon: 12.87 },
  };

  // ─── Helpers ─────────────────────────────────────────────────────────────────
  function highestLevel(levels) {
    return levels.reduce((best, l) =>
      LEVELS.indexOf(l) > LEVELS.indexOf(best) ? l : best, 'none');
  }

  // Single source of truth for "what's the overall level for this day" —
  // was duplicated (slightly differently) between render() and
  // check-pollen.mjs; both now call this instead.
  // `keys` (optional): only consider these POLLEN keys — the user's own
  // "Meine Allergene" selection in the app. Omitted/null = every pollen,
  // exactly as before. An empty array really does mean "nothing selected"
  // (-> 'none'); it's up to the caller to treat that as "no filter" if
  // that's what it wants. Unknown keys are ignored.
  function overallLevel(pollens, keys = null) {
    const wanted = keys == null ? null : new Set(keys);
    return highestLevel(POLLEN
      .filter((p) => !wanted || wanted.has(p.key))
      .map((p) => pollens?.[p.key]?.level ?? 'none'));
  }

  const MONTH_ABBR_DE = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

  // POLLEN[].season ("Jan – Mär" etc.) has existed since the very first
  // version of this app but was never read anywhere. All of this app's
  // ranges run forward within a calendar year (no Nov–Feb wraparound), so
  // a plain month-index comparison is enough.
  function isInSeason(pollenKey, dateStr) {
    const p = POLLEN.find((x) => x.key === pollenKey);
    if (!p?.season) return true; // no season data -> don't claim anything
    const [fromAbbr, toAbbr] = p.season.split('–').map((s) => s.trim());
    const from = MONTH_ABBR_DE.indexOf(fromAbbr);
    const to = MONTH_ABBR_DE.indexOf(toAbbr);
    if (from === -1 || to === -1) return true;
    const month = new Date(dateStr + 'T12:00:00').getMonth();
    return month >= from && month <= to;
  }

  function fmtDate(dateStr) {
    if (!dateStr) return '';
    return new Date(dateStr + 'T12:00:00').toLocaleDateString('de-DE', { day: 'numeric', month: 'short' });
  }

  function fmtDataTimestamp(ts) {
    if (!ts) return '';
    let date, timeStr;
    if (/^\d{4}-\d{2}-\d{2}T/.test(ts)) {
      date = new Date(ts);
      timeStr = date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
    } else {
      const [datePart] = ts.split(' ');
      date = new Date(datePart + 'T12:00:00');
      const m = ts.match(/\d{2}:\d{2}/);
      timeStr = m ? m[0] : null;
    }
    const dateStr = date.toLocaleDateString('de-DE', { day: 'numeric', month: 'long', timeZone: 'Europe/Berlin' });
    return timeStr ? `${dateStr}, ${timeStr} Uhr` : dateStr;
  }

  // Great-circle distance in km (haversine) — accurate for nearest-city
  // matching, unlike a raw Euclidean distance on lat/lon degrees.
  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const toRad = deg => deg * Math.PI / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  function nearestLocation(lat, lon) {
    let key = 'munich', distanceKm = Infinity;
    for (const [k, loc] of Object.entries(LOCATIONS)) {
      const d = haversineKm(lat, lon, loc.lat, loc.lon);
      if (d < distanceKm) { distanceKm = d; key = k; }
    }
    return { key, distanceKm };
  }

  // Closest ePIN monitor to a forecast point, or null when none is close
  // enough to stand in for that point. Ignores the city→station id stored
  // on LOCATIONS — that table hard-coded Ingolstadt to the Munich trap
  // (~70 km) and similar mismatches. Callers should pass the coordinates
  // actually being forecast (GPS fix, or the anchor city when the user
  // picked one).
  function nearestLglStation(lat, lon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    let best = null;
    for (const [id, station] of Object.entries(LGL_STATIONS)) {
      const distanceKm = haversineKm(lat, lon, station.lat, station.lon);
      if (!best || distanceKm < best.distanceKm) {
        best = { id, name: station.name, distanceKm };
      }
    }
    return best && best.distanceKm <= LGL_MAX_KM ? best : null;
  }

  // "Meine Allergene" as stored on a push subscription. null = no filter
  // (every pollen), matching the client's localStorage rule: an empty
  // selection or a selection of every pollen is the same as no filter.
  // Unknown keys are dropped. Not an array (missing field on old
  // subscriptions included) → null.
  function normalizeAllergenKeys(raw) {
    if (!Array.isArray(raw)) return null;
    const wanted = new Set(raw.filter((k) => typeof k === 'string'));
    const valid = POLLEN.map((p) => p.key).filter((k) => wanted.has(k));
    if (valid.length === 0 || valid.length === POLLEN.length) return null;
    return valid;
  }

  // ─── Data quality and source time policy ─────────────────────────────────────
  // The target area is Germany/Austria, independent of the device/runtime TZ.
  // DWD publishes once in the morning, ePIN every 3h; the buffers below are
  // app policy, not availability guarantees. OM does not expose a model run
  // timestamp in this endpoint, so its limit is on retrieval age, not model age.
  const HOUR_MS = 3600000;
  const SOURCE_MAX_AGE_MS = { dwd: 36 * HOUR_MS, lgl: 9 * HOUR_MS, om: 36 * HOUR_MS };
  const FUTURE_TOLERANCE_MS = 5 * 60000;
  const MAX_POLLEN_CONCENTRATION = 1000000; // technical sanity bound, not a medical threshold
  const MAX_FORECAST_DAYS = 7;

  const berlinFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });

  function berlinParts(date) {
    return Object.fromEntries(berlinFormatter.formatToParts(date).map(({ type, value }) => [type, value]));
  }

  function berlinDateStr(date = new Date()) {
    const { year, month, day } = berlinParts(date);
    return `${year}-${month}-${day}`;
  }

  function validDateStr(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(value + 'T00:00:00Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }

  // Parse DWD's timezone-less German local timestamp explicitly. Try the
  // two modern Berlin offsets and round-trip to reject impossible dates
  // (including the DST spring gap). For the repeated autumn hour choose
  // the earlier instant, conservatively treating it as older.
  function parseDwdTimestamp(value) {
    if (typeof value !== 'string') return null;
    const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?: Uhr)?$/.exec(value);
    if (!match || !validDateStr(match[1])) return null;
    const [, date, hour, minute, seconds = '00'] = match;
    if (+hour > 23 || +minute > 59 || +seconds > 59) return null;
    const wall = Date.parse(`${date}T${hour}:${minute}:${seconds}Z`);
    for (const offset of [2, 1]) {
      const ms = wall - offset * HOUR_MS;
      const p = berlinParts(new Date(ms));
      if (`${p.year}-${p.month}-${p.day}` === date && p.hour === hour && p.minute === minute && p.second === seconds) return ms;
    }
    return null;
  }

  function freshTimestamp(ms, source, now) {
    return Number.isFinite(ms) && ms > 0 && ms <= now + FUTURE_TOLERANCE_MS &&
      now - ms <= SOURCE_MAX_AGE_MS[source];
  }

  function validConcentration(value) {
    return Number.isFinite(value) && value >= 0 && value <= MAX_POLLEN_CONCENTRATION;
  }

  function forecastDate(date, today) {
    return validDateStr(date) && date >= today && date <= addDays(today, MAX_FORECAST_DAYS - 1);
  }

  function isFreshPollenEntry(entry, date, referenceDate = new Date()) {
    if (!entry || !Object.hasOwn(SOURCE_MAX_AGE_MS, entry.source) ||
        !LEVELS.includes(entry.level) || !Number.isFinite(entry.pct) || entry.pct < 0 || entry.pct > 100 ||
        typeof entry.display !== 'string' || !/^\d+(?:[.,]\d+)*$/.test(entry.display) ||
        entry.unit !== (entry.source === 'dwd' ? '/ 3' : 'K/m³')) return false;
    const today = berlinDateStr(referenceDate);
    if (!forecastDate(date, today) || typeof entry.timestamp !== 'string') return false;
    const ms = Date.parse(entry.timestamp);
    if (!freshTimestamp(ms, entry.source, referenceDate.getTime())) return false;
    if (entry.source === 'lgl') return date === today && berlinDateStr(new Date(ms - 1)) === today;
    if (entry.source === 'dwd') {
      const issue = berlinDateStr(new Date(ms));
      return date >= issue && date <= addDays(issue, 2);
    }
    // OM metadata reflects when our app fetched the response; a model run
    // timestamp is not exposed here. Never present it as a model issue time.
    const fetched = berlinDateStr(new Date(ms));
    return date >= fetched && date <= addDays(fetched, MAX_FORECAST_DAYS - 1);
  }

  function pollenCoverage(pollens, keys = null) {
    const wanted = keys == null ? null : new Set(keys);
    const entries = POLLEN.filter(p => !wanted || wanted.has(p.key));
    return { available: entries.filter(p => pollens?.[p.key] != null).length, total: entries.length };
  }

  // ─── DWD ─────────────────────────────────────────────────────────────────────
  function parseDwdVal(str) {
    if (typeof str !== 'string' || !Object.hasOwn(DWD_MAP, str)) return null;
    const e = DWD_MAP[str];
    const display = Number.isInteger(e.num) ? String(e.num) : e.num.toFixed(1);
    return { level: e.level, display, unit: '/ 3', source: 'dwd', pct: Math.round(e.num / 3 * 100) };
  }

  const DWD_FIELDS = ['today', 'tomorrow', 'dayafter_to'];

  function extractDWDDays(raw, partregionId, referenceDate = new Date()) {
    if (!Array.isArray(raw?.content)) return null;
    const issued = parseDwdTimestamp(raw.last_update);
    if (!freshTimestamp(issued, 'dwd', referenceDate.getTime())) return null;
    const region = raw.content.find(r => r?.partregion_id === partregionId);
    if (!region?.Pollen || typeof region.Pollen !== 'object') return null;
    const today = berlinDateStr(referenceDate);
    const issueDate = berlinDateStr(new Date(issued));
    const timestamp = new Date(issued).toISOString();
    const days = [0, 1, 2].map(i => {
      const date = addDays(today, i);
      const field = DWD_FIELDS.find((_, offset) => addDays(issueDate, offset) === date);
      return {
        date,
        dwd: field ? Object.fromEntries(POLLEN.filter(p => p.dwd).map(p => {
          const value = parseDwdVal(region.Pollen[p.dwd]?.[field]);
          return [p.key, value ? { ...value, timestamp, kind: 'forecast' } : null];
        })) : null,
      };
    });
    return { days, lastUpdate: raw.last_update };
  }

  // ─── Open-Meteo ──────────────────────────────────────────────────────────────
  function processOM(raw, referenceDate = new Date(), fetchedAt = referenceDate) {
    const times = raw?.hourly?.time;
    if (!Array.isArray(times) || !freshTimestamp(fetchedAt.getTime(), 'om', referenceDate.getTime())) return [];
    const today = berlinDateStr(referenceDate);
    const timestamp = fetchedAt.toISOString();
    const byDay = new Map();
    for (let i = 0; i < times.length; i++) {
      // POSIX timestamps let us identify the real Berlin date even on a
      // DST transition (Open-Meteo's local ISO format uses a fixed offset).
      // Also accept valid local ISO timestamps for compatible fixtures/data.
      const time = times[i];
      let date;
      if (Number.isInteger(time) && time > 0 && Number.isFinite(new Date(time * 1000).getTime())) {
        date = berlinDateStr(new Date(time * 1000));
      } else if (typeof time === 'string' && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time)) {
        date = time.slice(0, 10);
      } else continue;
      if (!forecastDate(date, today)) continue;
      if (!byDay.has(date)) byDay.set(date, {});
      const day = byDay.get(date);
      for (const p of POLLEN) {
        if (!p.om || !Array.isArray(raw.hourly[p.om])) continue;
        // Don't silently interpret explicitly incompatible units as grains/m³.
        const unit = raw.hourly_units?.[p.om];
        if (unit != null && !['grains/m³', 'grains/m3'].includes(String(unit).toLowerCase())) continue;
        const v = raw.hourly[p.om][i];
        if (!validConcentration(v)) continue;
        const prior = day[p.key] ?? { max: 0, samples: new Set() };
        prior.max = Math.max(prior.max, v);
        prior.samples.add(times[i]);
        day[p.key] = prior;
      }
    }
    return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, day]) => {
      const om = {};
      for (const p of POLLEN) {
        const sample = day[p.key];
        if (!sample) continue;
        const v = sample.max;
        const thr = OM_THR[p.om] || [10, 50, 200];
        const level = v < 0.5 ? 'none' : v < thr[0] ? 'low'
          : v < thr[1] ? 'medium' : v < thr[2] ? 'high' : 'very-high';
        const display = v < 1 ? '0' : Math.round(v).toLocaleString('de-DE');
        let pct;
        if (v < 0.5) pct = 0;
        else if (v < thr[0]) pct = Math.round((v / thr[0]) * 33);
        else if (v < thr[1]) pct = Math.round(33 + (v - thr[0]) / (thr[1] - thr[0]) * 33);
        else pct = Math.min(Math.round(66 + (v - thr[1]) / (thr[2] - thr[1]) * 34), 100);
        om[p.key] = { level, display, unit: 'K/m³', source: 'om', pct, timestamp,
          kind: 'forecast', sampleCount: sample.samples.size,
          expectedSamples: (parseDwdTimestamp(addDays(date, 1) + ' 00:00') - parseDwdTimestamp(date + ' 00:00')) / HOUR_MS };
      }
      return { date, om };
    });
  }

  // ─── Open-Meteo weather (rain hint) ─────────────────────────────────────────
  // Rain washes pollen out of the air, so a day with meaningful rainfall is
  // worth a hint even though it's not reflected in the pollen readings
  // themselves (those lag — a rainy morning shows in tomorrow's numbers,
  // not today's). Daily precipitation_sum in mm; >= this is "rain expected".
  const RAIN_THRESHOLD_MM = 1;

  function processWeather(raw) {
    const times = raw?.daily?.time;
    const sums = raw?.daily?.precipitation_sum;
    const byDate = {};
    if (!Array.isArray(times) || !Array.isArray(sums)) return byDate;
    for (let i = 0; i < times.length; i++) {
      if (validDateStr(times[i]) && Number.isFinite(sums[i]) && sums[i] >= 0) byDate[times[i]] = sums[i];
    }
    return byDate;
  }

  // ─── LGL Bayern ePIN ─────────────────────────────────────────────────────────
  function processLGL(raw, stationId, referenceDate = new Date()) {
    if (!Array.isArray(raw?.measurements) || !stationId) return null;
    const today = berlinDateStr(referenceDate);
    const now = referenceDate.getTime();
    const groups = new Map();
    for (const m of raw.measurements) {
      if (m?.location !== stationId || !Object.hasOwn(LGL_MAP, m?.polle) || !Array.isArray(m.data)) continue;
      const appKey = LGL_MAP[m.polle];
      const group = groups.get(appKey) ?? { pollen: m.polle, max: 0, latest: 0, samples: new Set() };
      for (const d of m.data) {
        if (!validConcentration(d?.value) || !Number.isInteger(d.to)) continue;
        const end = d.to * 1000;
        if (!Number.isFinite(new Date(end).getTime()) || end <= 0 || end > now + FUTURE_TOLERANCE_MS) continue;
        // API intervals are start inclusive/end exclusive. Midnight's
        // interval end belongs to the previous day, not the new day's data.
        if (berlinDateStr(new Date(end - 1)) !== today) continue;
        if (d.from != null && (!Number.isInteger(d.from) || d.from < 0 || d.from >= d.to || d.to - d.from > 86400)) continue;
        group.max = Math.max(group.max, d.value);
        group.latest = Math.max(group.latest, end);
        group.samples.add(d.to);
      }
      groups.set(appKey, group);
    }

    const result = {};
    let maxToTs = 0;
    for (const [appKey, group] of groups) {
      // Per-pollen freshness: a recent grass measurement cannot make old
      // birch data current. Use the maximum of today's valid measurements
      // only if this pollen itself has a recent valid observation.
      if (!freshTimestamp(group.latest, 'lgl', now)) continue;
      const maxVal = group.max;
      const thr = LGL_THR[group.pollen] || [1, 20, 200, 1000];
      const level = maxVal < thr[0] ? 'none'
        : maxVal < thr[1] ? 'low' : maxVal < thr[2] ? 'medium' : maxVal < thr[3] ? 'high' : 'very-high';
      const display = maxVal < 1 ? '0' : Math.round(maxVal).toLocaleString('de-DE');
      let pct;
      if (maxVal < thr[0]) pct = Math.round((maxVal / thr[0]) * 33);
      else if (maxVal < thr[1]) pct = Math.round(33 + (maxVal - thr[0]) / (thr[1] - thr[0]) * 33);
      else if (maxVal < thr[2]) pct = Math.round(66 + (maxVal - thr[1]) / (thr[2] - thr[1]) * 17);
      else pct = Math.min(Math.round(83 + (maxVal - thr[2]) / (thr[3] - thr[2]) * 17), 100);
      maxToTs = Math.max(maxToTs, group.latest);
      result[appKey] = { level, display, unit: 'K/m³', source: 'lgl', pct,
        timestamp: new Date(group.latest).toISOString(), kind: 'measurement', sampleCount: group.samples.size };
    }
    return Object.keys(result).length ? { data: result, dataDate: new Date(maxToTs).toISOString() } : null;
  }

  // ─── Merge by actual calendar date (never by array index) ─────────────────────
  function buildDays(dwdDays, omDays, lglToday = null, referenceDate = new Date()) {
    const today = berlinDateStr(referenceDate);
    const dwdByDate = new Map((dwdDays ?? []).filter(Boolean).map(day => [day.date, day.dwd]));
    const omByDate = new Map((omDays ?? []).filter(Boolean).map(day => [day.date, day.om]));
    const dates = [...dwdByDate.keys(), ...omByDate.keys()].filter(date => forecastDate(date, today));
    const lastDate = dates.sort().at(-1) ?? today;
    const len = Math.max(3, Math.round((Date.parse(lastDate) - Date.parse(today)) / 86400000) + 1);
    return Array.from({ length: len }, (_, i) => {
      const date = addDays(today, i);
      const dwd = dwdByDate.get(date), om = omByDate.get(date);
      const lgl = i === 0 ? lglToday : null;
      const pollens = Object.fromEntries(POLLEN.map(p => [p.key,
        lgl?.[p.key] ?? dwd?.[p.key] ?? om?.[p.key] ?? null]));
      return { date, pollens };
    });
  }

  // Shared client/server entry point. Every source is optional; a transport
  // error (null) is distinguished from a response with no valid current
  // data. Status describes actual usable values, not HTTP success alone.
  function prepareForecast({ rawDwd = null, rawOM = null, rawLgl = null,
    dwdRegion = null, stationId = null, referenceDate = new Date() } = {}) {
    const dwd = dwdRegion != null ? extractDWDDays(rawDwd, dwdRegion, referenceDate) : null;
    const om = processOM(rawOM, referenceDate);
    const lgl = stationId ? processLGL(rawLgl, stationId, referenceDate) : null;
    const days = buildDays(dwd?.days, om, lgl?.data, referenceDate);
    const has = (values) => !!values && Object.values(values).some(Boolean);
    const sourceStates = Object.fromEntries([
      ['lgl', stationId, rawLgl, has(lgl?.data)],
      ['dwd', dwdRegion, rawDwd, !!dwd?.days.some(day => has(day.dwd))],
      ['om', true, rawOM, om.some(day => has(day.om))],
    ].filter(([, enabled]) => enabled != null && enabled !== false)
      .map(([source, , raw, present]) => [source, present ? 'available' : raw == null ? 'unavailable' : 'no-current-data']));
    return { days, sourceStates };
  }

  // An offline cache may contain legacy entries, elapsed days, or expired
  // provider data. Re-anchor to today's date and remove individual stale
  // rows; keep date gaps explicit instead of rendering a false zero.
  function sanitizeCachedForecast(days, referenceDate = new Date()) {
    const today = berlinDateStr(referenceDate);
    const byDate = new Map((Array.isArray(days) ? days : [])
      .filter(day => forecastDate(day?.date, today)).map(day => [day.date, day.pollens]));
    const last = [...byDate.keys()].sort().at(-1) ?? today;
    const len = Math.max(3, Math.round((Date.parse(last) - Date.parse(today)) / 86400000) + 1);
    return Array.from({ length: len }, (_, i) => {
      const date = addDays(today, i);
      const saved = byDate.get(date);
      return { date, pollens: Object.fromEntries(POLLEN.map(p => {
        const entry = saved?.[p.key];
        return [p.key, isFreshPollenEntry(entry, date, referenceDate) ? entry : null];
      })) };
    });
  }

  // Number, unit and bar for one pollen entry. Always the entry's own
  // source — a legacy `omDisplay` left on a cached DWD row is ignored, so
  // colour (entry.level) and the figure can't come from different APIs.
  function pollenDisplay(entry) {
    if (!entry || entry.display == null) return null;
    return { value: entry.display, unit: entry.unit, pct: entry.pct };
  }

  // Level increases only, for the scheduled push. A grains/m³ wiggle inside
  // the same bucket is not a change, and a drop isn't either — those used
  // to notify on every 2-hour run. `keys` (null = all) is the subscriber's
  // allergen filter. `skipKeys` are pollens already notified today.
  function diffTodayPollens(prevPollens, currPollens, { keys = null, skipKeys = null } = {}) {
    const wanted = keys == null ? null : new Set(keys);
    const skip = new Set(skipKeys ?? []);
    const changes = [];
    for (const p of POLLEN) {
      if (wanted && !wanted.has(p.key)) continue;
      if (skip.has(p.key)) continue;
      const prevEntry = prevPollens?.[p.key] ?? null;
      const currEntry = currPollens?.[p.key] ?? null;
      const prevLevel = prevEntry?.level ?? 'none';
      const currLevel = currEntry?.level ?? 'none';
      // Unknown labels sit at -1 and therefore never count as an increase.
      if (LEVELS.indexOf(currLevel) <= LEVELS.indexOf(prevLevel)) continue;
      const prevD = pollenDisplay(prevEntry);
      const currD = pollenDisplay(currEntry);
      changes.push({
        key: p.key,
        name: p.name,
        prevLevel, currLevel,
        prevValue: prevD ? `${prevD.value} ${prevD.unit}` : null,
        currValue: currD ? `${currD.value} ${currD.unit}` : null,
        currSource: currEntry?.source ?? null,
      });
    }
    return changes;
  }

  // Builds the push notification title/body from a diff produced by
  // diffTodayPollens(). Always includes the *new* value per changed
  // pollen (not just "something changed"), per the app's actual use case.
  function formatChangeNotification(changes, overallLevel, locationName, coverage = null) {
    const where = locationName ? ` – ${locationName}` : '';
    const title = `Pollenwerte aktualisiert${where}`;
    const summary = SUMMARY_DE[overallLevel] ?? '';
    const levelLine = coverage && coverage.available < coverage.total
      ? `${summary} (${coverage.available}/${coverage.total} Arten)` : summary;
    const sourceLabel = { lgl: 'ePIN Messung', dwd: 'DWD Prognose', om: 'OM Modell' };
    const changeLine = changes
      .map((c) => c.currValue ? `${c.name}: ${c.currValue}${sourceLabel[c.currSource] ? ' (' + sourceLabel[c.currSource] + ')' : ''}` : `${c.name}: keine Daten mehr`)
      .join(' · ');
    const body = [levelLine, changeLine].filter(Boolean).join(' — ');
    return { title, body };
  }

  // ─── Symptom diary ───────────────────────────────────────────────────────────
  // The user's own daily "how do I feel" entries, stored client-side only
  // (localStorage in app/storage.mjs) as a list of { date, severity, note }.
  // Deliberately local-only for the MVP — no backend sync.
  const SYMPTOM_LEVELS    = ['none', 'mild', 'moderate', 'severe'];
  const SYMPTOM_LABELS_DE = { none: 'Kein Symptom', mild: 'Leicht', moderate: 'Mittel', severe: 'Stark' };
  const SYMPTOM_KEEP_DAYS = 90;
  const SYMPTOM_NOTE_MAX  = 280;

  // "YYYY-MM-DD" in the device's *local* timezone. toISOString() is UTC,
  // which in Germany/Austria is still "yesterday" until 01:00/02:00 local —
  // an entry logged just after midnight would land on the wrong day.
  function localDateStr(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  // Calendar-day arithmetic on "YYYY-MM-DD" strings. Done in UTC so a DST
  // switch can't turn "+1 day" into 23 or 25 hours and skip/repeat a date.
  function addDays(dateStr, n) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().split('T')[0];
  }

  // localStorage is an external boundary (older app versions, hand edits,
  // another tab mid-write) — keep only well-formed entries, one per date
  // (last one wins), sorted oldest first.
  function sanitizeSymptomEntries(raw) {
    if (!Array.isArray(raw)) return [];
    const byDate = {};
    for (const e of raw) {
      if (typeof e?.date !== 'string' || !validDateStr(e.date)) continue;
      if (!SYMPTOM_LEVELS.includes(e.severity)) continue;
      const note = typeof e.note === 'string' ? e.note.trim().slice(0, SYMPTOM_NOTE_MAX) : '';
      byDate[e.date] = { date: e.date, severity: e.severity, note };
    }
    return Object.values(byDate).sort((a, b) => a.date.localeCompare(b.date));
  }

  // Keeps the last `keepDays` calendar days, today included.
  function pruneSymptomEntries(entries, todayStr, keepDays = SYMPTOM_KEEP_DAYS) {
    const cutoff = addDays(todayStr, -(keepDays - 1));
    return entries.filter((e) => e.date >= cutoff && e.date <= todayStr);
  }

  // One entry per calendar day: saving again on the same day replaces that
  // day's entry (that's how "edit today's entry" works). Returns a new
  // list — never mutates `entries`. An invalid `entry` is ignored.
  function upsertSymptomEntry(entries, entry, todayStr, keepDays = SYMPTOM_KEEP_DAYS) {
    const [valid] = sanitizeSymptomEntries([entry]);
    const rest = sanitizeSymptomEntries(entries).filter((e) => !valid || e.date !== valid.date);
    const merged = valid ? sanitizeSymptomEntries([...rest, valid]) : rest;
    return pruneSymptomEntries(merged, todayStr, keepDays);
  }

  // ─── Calendar-day pollen history ──────────────────────────────────────────
  // History is a sample from the actual day, not a reconstruction from a
  // forecast for a future date. Never apply today's freshness limit to a
  // historical sample: validate it against its original capture time.
  const HISTORY_KEEP_DAYS = 90;
  const HISTORY_RANGES = [7, 30, 90];

  function cleanHistoryPollen(entry, date, captured) {
    if (!entry || !Object.hasOwn(SOURCE_MAX_AGE_MS, entry.source) ||
        !LEVELS.includes(entry.level) || !Number.isFinite(entry.pct) || entry.pct < 0 || entry.pct > 100 ||
        typeof entry.display !== 'string' || entry.display.length > 20 || !/^\d+(?:[.,]\d+)*$/.test(entry.display) ||
        entry.unit !== (entry.source === 'dwd' ? '/ 3' : 'K/m³')) return null;
    const timestamp = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
    if (captured != null) {
      if (!isFreshPollenEntry(entry, date, new Date(captured))) return null;
    } else if (Number.isFinite(timestamp)) {
      // Phase 2 stored source timestamps but no capture time. Validate
      // source/date consistency; the original fetch age cannot be proven.
      const reference = entry.source === 'lgl' ? timestamp - 1 : timestamp;
      if (!isFreshPollenEntry(entry, date, new Date(reference))) return null;
    } else if (entry.timestamp != null) {
      return null;
    }
    const clean = { source: entry.source, level: entry.level, display: entry.display, unit: entry.unit, pct: entry.pct };
    if (Number.isFinite(timestamp)) clean.timestamp = new Date(timestamp).toISOString();
    if (entry.kind === 'measurement' || entry.kind === 'forecast') clean.kind = entry.kind;
    if (Number.isInteger(entry.sampleCount) && entry.sampleCount >= 0 && entry.sampleCount <= 25) clean.sampleCount = entry.sampleCount;
    if ([23, 24, 25].includes(entry.expectedSamples)) clean.expectedSamples = entry.expectedSamples;
    return clean;
  }

  function historyRow(date, pollens, captured) {
    const clean = Object.fromEntries(POLLEN.map(p => [p.key, cleanHistoryPollen(pollens?.[p.key], date, captured)]));
    const coverage = pollenCoverage(clean);
    if (!coverage.available) return null;
    return { date, recordedAt: captured == null ? null : new Date(captured).toISOString(),
      overall: overallLevel(clean), pollens: clean, coverage };
  }

  function makeHistoryEntry(date, pollens, referenceDate = new Date()) {
    if (!validDateStr(date) || !Number.isFinite(referenceDate?.getTime?.()) || date !== berlinDateStr(referenceDate)) return null;
    return historyRow(date, pollens, referenceDate.getTime());
  }

  // Combines local and server rows by calendar date. One whole, most
  // recently captured sample wins (never invent a combination of readings
  // from different retrievals); a dated sample wins over legacy entries.
  function mergePollenHistory(histories, todayStr = berlinDateStr()) {
    const cutoff = addDays(todayStr, -(HISTORY_KEEP_DAYS - 1));
    const maxCapture = Date.now() + FUTURE_TOLERANCE_MS;
    const byDate = new Map();
    for (const history of histories) {
      if (!Array.isArray(history)) continue;
      for (const raw of history) {
        if (!validDateStr(raw?.date) || raw.date < cutoff || raw.date > todayStr) continue;
        const captured = raw.recordedAt == null ? null : typeof raw.recordedAt === 'string' ? Date.parse(raw.recordedAt) : NaN;
        if (captured != null && (!Number.isFinite(captured) || captured > maxCapture || berlinDateStr(new Date(captured)) !== raw.date)) continue;
        const row = historyRow(raw.date, raw.pollens, captured);
        if (!row) continue;
        const old = byDate.get(row.date);
        if (!old || (row.recordedAt ?? '') >= (old.recordedAt ?? '')) byDate.set(row.date, row);
      }
    }
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  }

  // An unbroken calendar axis makes gaps explicit instead of compressing
  // nonconsecutive data points into adjacent days. Both rows share dates.
  function mergeSymptomsWithHistory(history, symptoms, todayStr, days = 7) {
    const range = HISTORY_RANGES.includes(days) ? days : 7;
    const histByDate = new Map((history ?? []).map(h => [h.date, h]));
    const symByDate = new Map(sanitizeSymptomEntries(symptoms).map(s => [s.date, s]));
    return Array.from({ length: range }, (_, i) => {
      const date = addDays(todayStr, i - range + 1);
      return { date, pollen: histByDate.get(date) ?? null, symptom: symByDate.get(date) ?? null };
    });
  }

  return {
    LOCATIONS, POLLEN, LGL_MAP, LGL_THR, OM_THR, DWD_MAP, LEVELS, SUMMARY_DE, SNAP_MAX_KM, LGL_MAX_KM, LGL_STATIONS, RAIN_THRESHOLD_MM,
    SYMPTOM_LEVELS, SYMPTOM_LABELS_DE, SYMPTOM_KEEP_DAYS, SYMPTOM_NOTE_MAX, HISTORY_KEEP_DAYS, HISTORY_RANGES,
    highestLevel, overallLevel, isInSeason, fmtDate, fmtDataTimestamp, haversineKm, nearestLocation, nearestLglStation, normalizeAllergenKeys,
    parseDwdVal, parseDwdTimestamp, extractDWDDays, processOM, processLGL, buildDays, processWeather,
    berlinDateStr, prepareForecast, sanitizeCachedForecast, isFreshPollenEntry, pollenCoverage, SOURCE_MAX_AGE_MS,
    pollenDisplay, diffTodayPollens, formatChangeNotification,
    localDateStr, addDays, sanitizeSymptomEntries, pruneSymptomEntries, upsertSymptomEntry, mergeSymptomsWithHistory, makeHistoryEntry, mergePollenHistory,
  };
});
