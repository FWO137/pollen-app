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

  // ─── DWD ─────────────────────────────────────────────────────────────────────
  function parseDwdVal(str) {
    if (!str || str === '-1') return null;
    const e = DWD_MAP[str];
    if (!e) return null;
    const display = Number.isInteger(e.num) ? String(e.num) : e.num.toFixed(1);
    return { level: e.level, display, unit: '/ 3', source: 'dwd', pct: Math.round(e.num / 3 * 100) };
  }

  const DWD_FIELDS = ['today', 'tomorrow', 'dayafter_to'];

  // `referenceDate` is the real current moment (injectable for tests).
  // DWD publishes once a day; its `last_update` (and hence its 'today'
  // field) can still describe *yesterday* in the hours before that day's
  // refresh lands. Anchoring the 3-day window on `last_update` — like this
  // function used to — silently mislabels a stale forecast as "today"
  // instead of comparing it against the real current date and shifting
  // which DWD field ('today'/'tomorrow'/'dayafter_to') maps to which real
  // calendar day, dropping whatever falls outside DWD's 3-day window.
  function extractDWDDays(raw, partregionId, referenceDate = new Date()) {
    const region = raw.content.find(r => r.partregion_id === partregionId);
    if (!region) return null;
    const p = region.Pollen;

    const lastUpdateDate = new Date(raw.last_update.split(' ')[0] + 'T12:00:00');
    const today = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate(), 12);
    const staleDays = Math.round((today - lastUpdateDate) / 86400000);

    const days = [0, 1, 2].map(i => {
      const d = new Date(today);
      d.setDate(d.getDate() + i);
      const field = DWD_FIELDS[staleDays + i]; // undefined if outside DWD's window
      return {
        date: d.toISOString().split('T')[0],
        dwd: field ? {
          hazel:   parseDwdVal(p.Hasel?.[field]),
          alder:   parseDwdVal(p.Erle?.[field]),
          ash:     parseDwdVal(p.Esche?.[field]),
          birch:   parseDwdVal(p.Birke?.[field]),
          grass:   parseDwdVal(p.Graeser?.[field]),
          rye:     parseDwdVal(p.Roggen?.[field]),
          mugwort: parseDwdVal(p.Beifuss?.[field]),
          ragweed: parseDwdVal(p.Ambrosia?.[field]),
        } : null,
      };
    });
    return { days, lastUpdate: raw.last_update };
  }

  // ─── Open-Meteo ──────────────────────────────────────────────────────────────
  function processOM(raw) {
    const times = raw.hourly.time;
    const byDay = {};
    for (let i = 0; i < times.length; i++) {
      const date = times[i].split('T')[0];
      if (!byDay[date]) byDay[date] = { date };
      for (const p of POLLEN) {
        if (!p.om) continue;
        const v = raw.hourly[p.om]?.[i];
        if (!Number.isFinite(v) || v < 0) continue;
        byDay[date][p.key] = Math.max(byDay[date][p.key] ?? 0, v);
      }
    }
    return Object.values(byDay)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(day => {
        const om = {};
        for (const p of POLLEN) {
          if (!p.om) continue;
          const v = day[p.key];
          if (v == null) continue;
          const thr = OM_THR[p.om] || [10, 50, 200];
          const level = v < 0.5 ? 'none'
            : v < thr[0] ? 'low'
            : v < thr[1] ? 'medium'
            : v < thr[2] ? 'high' : 'very-high';
          const display = v < 1 ? '0' : Math.round(v).toLocaleString('de-DE');
          let pct;
          if (v < 0.5)         pct = 0;
          else if (v < thr[0]) pct = Math.round((v / thr[0]) * 33);
          else if (v < thr[1]) pct = Math.round(33 + (v - thr[0]) / (thr[1] - thr[0]) * 33);
          else                 pct = Math.min(Math.round(66 + (v - thr[1]) / (thr[2] - thr[1]) * 34), 100);
          om[p.key] = { level, display, unit: 'K/m³', source: 'om', pct };
        }
        return { date: day.date, om };
      });
  }

  // ─── Open-Meteo weather (rain hint) ─────────────────────────────────────────
  // Rain washes pollen out of the air, so a day with meaningful rainfall is
  // worth a hint even though it's not reflected in the pollen readings
  // themselves (those lag — a rainy morning shows in tomorrow's numbers,
  // not today's). Daily precipitation_sum in mm; >= this is "rain expected".
  const RAIN_THRESHOLD_MM = 1;

  function processWeather(raw) {
    const times = raw?.daily?.time ?? [];
    const sums  = raw?.daily?.precipitation_sum ?? [];
    const byDate = {};
    for (let i = 0; i < times.length; i++) byDate[times[i]] = sums[i] ?? 0;
    return byDate;
  }

  // ─── LGL Bayern ePIN ─────────────────────────────────────────────────────────
  function processLGL(raw, stationId) {
    const result = {};
    let maxToTs = null;
    for (const m of raw.measurements) {
      if (m.location !== stationId) continue;
      const appKey = LGL_MAP[m.polle];
      if (!appKey) continue;
      const values = (m.data ?? []).map(d => d.value).filter(v => Number.isFinite(v) && v >= 0);
      if (!values.length) continue;
      const maxVal = Math.max(...values);
      for (const d of m.data) {
        if (d.to != null && (maxToTs == null || d.to > maxToTs)) maxToTs = d.to;
      }
      const thr = LGL_THR[m.polle] || [1, 20, 200, 1000];
      const level = maxVal < thr[0] ? 'none'
        : maxVal < thr[1] ? 'low'
        : maxVal < thr[2] ? 'medium'
        : maxVal < thr[3] ? 'high' : 'very-high';
      const display = maxVal < 1 ? '0' : Math.round(maxVal).toLocaleString('de-DE');
      let pct;
      if (maxVal < thr[0])      pct = Math.round((maxVal / thr[0]) * 33);
      else if (maxVal < thr[1]) pct = Math.round(33 + (maxVal - thr[0]) / (thr[1] - thr[0]) * 33);
      else if (maxVal < thr[2]) pct = Math.round(66 + (maxVal - thr[1]) / (thr[2] - thr[1]) * 17);
      else                      pct = Math.min(Math.round(83 + (maxVal - thr[2]) / (thr[3] - thr[2]) * 17), 100);
      result[appKey] = { level, display, unit: 'K/m³', source: 'lgl', pct };
    }
    const dataDate = maxToTs != null ? new Date(maxToTs * 1000).toISOString() : null;
    return Object.keys(result).length > 0 ? { data: result, dataDate } : null;
  }

  // ─── Merge ───────────────────────────────────────────────────────────────────
  function buildDays(dwdDays, omDays, lglToday = null) {
    const len = Math.max(dwdDays?.length ?? 0, omDays?.length ?? 0, 3);
    return Array.from({ length: len }, (_, i) => {
      const dwd  = dwdDays?.[i]?.dwd;
      const om   = omDays?.[i]?.om;
      const lgl  = i === 0 ? lglToday : null;
      const date = dwdDays?.[i]?.date ?? omDays?.[i]?.date;
      const pollens = {};
      for (const p of POLLEN) {
        // One source owns the whole entry: level, number and bar. Mixing
        // DWD's 0–3 stage with Open-Meteo's grains/m³ made the colour say
        // one thing and the figure another. Priority is unchanged
        // (ePIN measurement, then DWD region, then Open-Meteo).
        if (lgl?.[p.key] != null) {
          pollens[p.key] = lgl[p.key];
        } else if (dwd?.[p.key] != null) {
          pollens[p.key] = dwd[p.key];
        } else if (om?.[p.key] != null) {
          pollens[p.key] = om[p.key];
        } else {
          pollens[p.key] = null;
        }
      }
      return { date, pollens };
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
      });
    }
    return changes;
  }

  // Builds the push notification title/body from a diff produced by
  // diffTodayPollens(). Always includes the *new* value per changed
  // pollen (not just "something changed"), per the app's actual use case.
  function formatChangeNotification(changes, overallLevel, locationName) {
    const where = locationName ? ` – ${locationName}` : '';
    const title = `Pollenwerte aktualisiert${where}`;
    const levelLine = SUMMARY_DE[overallLevel] ?? '';
    const changeLine = changes
      .map((c) => (c.currValue ? `${c.name}: ${c.currValue}` : `${c.name}: keine Daten mehr`))
      .join(' · ');
    const body = [levelLine, changeLine].filter(Boolean).join(' — ');
    return { title, body };
  }

  // ─── Symptom diary ───────────────────────────────────────────────────────────
  // The user's own daily "how do I feel" entries, stored client-side only
  // (localStorage in index.html) as a list of { date, severity, note }.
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
      if (typeof e?.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.date)) continue;
      if (!SYMPTOM_LEVELS.includes(e.severity)) continue;
      const note = typeof e.note === 'string' ? e.note.trim().slice(0, SYMPTOM_NOTE_MAX) : '';
      byDate[e.date] = { date: e.date, severity: e.severity, note };
    }
    return Object.values(byDate).sort((a, b) => a.date.localeCompare(b.date));
  }

  // Keeps the last `keepDays` calendar days, today included.
  function pruneSymptomEntries(entries, todayStr, keepDays = SYMPTOM_KEEP_DAYS) {
    const cutoff = addDays(todayStr, -(keepDays - 1));
    return entries.filter((e) => e.date >= cutoff);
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

  // Lines up the user's symptom entries with the server-side pollen history
  // (netlify/functions/history.mjs) by date, for the trend view. The date
  // axis is the union of both sources' dates, last `days` of it — so it's
  // exactly history.slice(-days) when there are no symptom entries (the
  // trend view's existing behavior), and still works with symptoms alone
  // when history is empty/null (no push subscription for this location).
  // Symptom entries only count if they fall in the last `windowDays` up to
  // today, so a months-old entry never shows up in a "recent" trend.
  function mergeSymptomsWithHistory(history, symptoms, todayStr, days = 7, windowDays = 14) {
    const windowStart = addDays(todayStr, -(windowDays - 1));
    const histByDate = {};
    for (const h of history ?? []) if (h?.date) histByDate[h.date] = h;
    const symByDate = {};
    for (const s of symptoms ?? []) {
      if (s?.date && s.date >= windowStart && s.date <= todayStr) symByDate[s.date] = s;
    }
    const dates = [...new Set([...Object.keys(histByDate), ...Object.keys(symByDate)])]
      .sort()
      .slice(-days);
    return dates.map((date) => ({
      date,
      pollen: histByDate[date] ?? null,
      symptom: symByDate[date] ?? null,
    }));
  }

  return {
    LOCATIONS, POLLEN, LGL_MAP, LGL_THR, OM_THR, DWD_MAP, LEVELS, SUMMARY_DE, SNAP_MAX_KM, LGL_MAX_KM, LGL_STATIONS, RAIN_THRESHOLD_MM,
    SYMPTOM_LEVELS, SYMPTOM_LABELS_DE, SYMPTOM_KEEP_DAYS, SYMPTOM_NOTE_MAX,
    highestLevel, overallLevel, isInSeason, fmtDate, fmtDataTimestamp, haversineKm, nearestLocation, nearestLglStation, normalizeAllergenKeys,
    parseDwdVal, extractDWDDays, processOM, processLGL, buildDays, processWeather,
    pollenDisplay, diffTodayPollens, formatChangeNotification,
    localDateStr, addDays, sanitizeSymptomEntries, pruneSymptomEntries, upsertSymptomEntry, mergeSymptomsWithHistory,
  };
});
