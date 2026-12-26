// @ts-check
import { test, expect } from '@playwright/test';

test.use({ timezoneId: 'Europe/Berlin' });
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-08-17T06:00:00Z'));
  // Network fixtures should not depend on third-party lookups.
  await page.route('**/nominatim.openstreetmap.org/**', route => route.abort());
  await page.route('**/api.open-meteo.com/v1/forecast**', route => route.fulfill({ json: { daily: { time: [], precipitation_sum: [] } } }));
});

const OM_FIXTURE = {
  hourly: {
    time: ['2026-08-17T00:00'],
    alder_pollen: [50], birch_pollen: [5], grass_pollen: [120],
    mugwort_pollen: [1], ragweed_pollen: [1], olive_pollen: [0],
  },
};

async function stubMunichGeolocation(page) {
  await page.addInitScript(() => {
    navigator.geolocation.getCurrentPosition = (success) => {
      setTimeout(() => success({ coords: { latitude: 48.1351, longitude: 11.5820, accuracy: 10 } }), 10);
    };
  });
}

// Lets a test fast-forward Date.now() (window.__advanceClock(ms)) and force
// document.visibilityState (window.__setVisible(bool)) without waiting real
// wall-clock minutes or needing a real backgrounded tab.
async function installControllableClock(page) {
  await page.addInitScript(() => {
    const RealDate = Date;
    let offset = 0;
    class FakeDate extends RealDate {
      constructor(...args) {
        if (args.length === 0) return new RealDate(RealDate.now() + offset);
        return new RealDate(...args);
      }
      static now() { return RealDate.now() + offset; }
    }
    window.Date = FakeDate;
    window.__advanceClock = (ms) => { offset += ms; };

    let visible = true;
    Object.defineProperty(document, 'visibilityState', { get: () => (visible ? 'visible' : 'hidden') });
    window.__setVisible = (v) => {
      visible = v;
      document.dispatchEvent(new Event('visibilitychange'));
    };
  });
}

test.describe('pollen-logic.js load failure', () => {
  // Regression test: before this guard existed, a failed pollen-logic.js
  // load left the app hanging forever on "Standort wird ermittelt …" with
  // no error shown at all (the window.PollenLogic destructuring threw
  // uncaught and silently halted the rest of the script).
  test('shows a real error message instead of hanging silently', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.route('**/pollen-logic.js', (route) => route.abort());
    await page.goto('/');
    await page.waitForTimeout(500);

    await expect(page.locator('.state-view')).toBeVisible();
    await expect(page.locator('.state-view')).toContainText('App konnte nicht geladen werden');
    await expect(page.locator('#locationName')).toHaveText('Standort ermitteln …'); // never got past the guard
    expect(pageErrors).toEqual([]);
  });
});

test.describe('refresh race condition', () => {
  // Regression test: loadData() had no request sequencing. A manual
  // refresh fired while a background refresh (from cache hydration) was
  // still in flight could have its result overwritten by the background
  // one if that response happened to land later — whichever network
  // response arrived last won, regardless of which request was actually
  // more recent/intended.
  test('the later-started request wins, even if its response arrives first', async ({ page }) => {
    const SLOW_OM = { hourly: { time: ['2026-08-17T00:00'], alder_pollen: [0], birch_pollen: [0], grass_pollen: [9999], mugwort_pollen: [0], ragweed_pollen: [0], olive_pollen: [0] } };
    const FAST_OM = { hourly: { time: ['2026-08-17T00:00'], alder_pollen: [0], birch_pollen: [0], grass_pollen: [0], mugwort_pollen: [0], ragweed_pollen: [0], olive_pollen: [0] } };

    await stubMunichGeolocation(page);
    await page.route('**/dwd-api', (route) => route.abort());
    await page.route('**/lgl-api', (route) => route.abort());

    let callCount = 0;
    await page.route('**/air-quality-api.open-meteo.com/**', async (route) => {
      callCount++;
      if (callCount === 1) {
        // Request #1 (background refresh from cache hydration): started
        // first, but deliberately answers last.
        await new Promise((r) => setTimeout(r, 1000));
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SLOW_OM) });
      }
      // Request #2 (manual geoBtn click, fired while #1 is in flight):
      // started second, but answers first.
      await new Promise((r) => setTimeout(r, 100));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(FAST_OM) });
    });

    // Seed the cache via an init script — it must be in place *before* the
    // app's own script runs, or the plain page.goto() below triggers its
    // own uncached fetch first and throws off which request is #1 vs #2.
    const pollenKeys = ['hazel', 'alder', 'ash', 'birch', 'plane', 'olive', 'grass', 'rye', 'mugwort', 'ragweed'];
    await page.addInitScript((keys) => {
      localStorage.setItem('pollenCacheV1', JSON.stringify({
        locationKey: 'munich',
        locationSource: 'gps',
        customCoords: null,
        data: [0, 1, 2].map((i) => ({
          date: `2026-08-${17 + i}`,
          pollens: Object.fromEntries(keys.map((k) => [k, null])),
        })),
        dataTimestamp: null,
        locationName: 'München',
        savedAt: Date.now(),
      }));
    }, pollenKeys);

    // This single load hydrates instantly from cache and kicks off
    // requestGeo({background:true}) — that's request #1.
    await page.goto('/');
    await expect(page.locator('.pollen-list')).toBeVisible();

    // Fire the manual refresh (request #2) while #1 is still in flight.
    await page.waitForTimeout(150);
    await page.click('#chooseLocationBtn');
    await page.click('#geoBtn');

    // Let both requests fully resolve.
    await page.waitForTimeout(1400);

    // If the race guard is broken, request #1's stale "very-high grass"
    // result (which answers last) would win and show a Gräser row.
    await expect(page.locator('.p-row', { hasText: 'Gräser' })).toHaveCount(0);
  });
});

test.describe('staleness refresh on return-to-tab', () => {
  // Regression test: previously nothing re-fetched on its own — a tab left
  // open past DWD's once-a-day / LGL's hourly refresh cadence (or simply
  // backgrounded and returned to later) kept showing the same data
  // indefinitely, with no trigger to reload it.
  test('re-fetches once the tab becomes visible again after 30+ minutes, but not sooner', async ({ page }) => {
    await stubMunichGeolocation(page);
    await installControllableClock(page);
    await page.route('**/dwd-api', (route) => route.abort());
    await page.route('**/lgl-api', (route) => route.abort());

    let omCalls = 0;
    await page.route('**/air-quality-api.open-meteo.com/**', (route) => {
      omCalls++;
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(OM_FIXTURE) });
    });

    await page.goto('/');
    await expect(page.locator('.pollen-list')).toBeVisible();
    expect(omCalls).toBe(1);

    // Tab briefly hidden and visible again well within the staleness
    // window — must NOT trigger a second fetch.
    await page.evaluate(() => window.__setVisible(false));
    await page.evaluate(() => window.__advanceClock(2 * 60 * 1000)); // +2 min
    await page.evaluate(() => window.__setVisible(true));
    await page.waitForTimeout(300);
    expect(omCalls).toBe(1);

    // Now push well past the 30-minute staleness threshold and return to
    // the tab again — this time it must refetch.
    await page.evaluate(() => window.__setVisible(false));
    await page.evaluate(() => window.__advanceClock(31 * 60 * 1000)); // +31 min more (33 min total)
    await page.evaluate(() => window.__setVisible(true));
    await expect.poll(() => omCalls, { timeout: 5000 }).toBe(2);
  });
});

// Mocks navigator.standalone (iOS's "installed to home screen" signal),
// Notification.requestPermission, and PushManager.subscribe/getSubscription
// — a real push subscription needs an actual browser push service, which
// isn't available in an automated test, so this verifies everything up to
// that boundary: UI gating, and exactly what gets POSTed to the server.
async function installPushMocks(page, { standalone = true } = {}) {
  await page.addInitScript((standaloneVal) => {
    if (standaloneVal) {
      Object.defineProperty(window.navigator, 'standalone', { value: true, configurable: true });
    }
    window.Notification = window.Notification || function () {};
    Object.defineProperty(window.Notification, 'permission', { value: 'granted', configurable: true });
    window.Notification.requestPermission = async () => 'granted';

    let subscribed = null;
    const fakeSub = {
      endpoint: 'https://push.example/fake-endpoint',
      toJSON() { return { endpoint: this.endpoint, keys: { p256dh: 'fake-p256dh', auth: 'fake-auth' } }; },
      unsubscribe: async () => { subscribed = null; return true; },
    };
    if (window.PushManager) {
      window.PushManager.prototype.subscribe = async function () { subscribed = fakeSub; return fakeSub; };
      window.PushManager.prototype.getSubscription = async function () { return subscribed; };
    }
  }, standalone);
}

test.describe('push notification subscribe UI', () => {
  test('a regular (non-standalone) tab shows a hint instead of a working button', async ({ page }) => {
    await stubMunichGeolocation(page);
    await installPushMocks(page, { standalone: false });
    await page.route('**/air-quality-api.open-meteo.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(OM_FIXTURE) }));
    await page.route('**/dwd-api', (route) => route.abort());
    await page.route('**/lgl-api', (route) => route.abort());

    await page.goto('/');
    await expect(page.locator('.pollen-list')).toBeVisible();

    await expect(page.locator('#notifySection')).toContainText('Zum Home-Bildschirm hinzufügen');
    await expect(page.locator('#notifySection button')).toHaveCount(0);
  });

  test('installed (standalone) app: subscribing and unsubscribing POST the right payloads', async ({ page }) => {
    await stubMunichGeolocation(page);
    await installPushMocks(page, { standalone: true });
    await page.route('**/air-quality-api.open-meteo.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(OM_FIXTURE) }));
    await page.route('**/dwd-api', (route) => route.abort());
    await page.route('**/lgl-api', (route) => route.abort());

    let subscribeBody = null;
    await page.route('**/.netlify/functions/subscribe', async (route) => {
      subscribeBody = JSON.parse(route.request().postData());
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    });
    let unsubscribeBody = null;
    await page.route('**/.netlify/functions/unsubscribe', async (route) => {
      unsubscribeBody = JSON.parse(route.request().postData());
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    });

    await page.goto('/');
    await expect(page.locator('.pollen-list')).toBeVisible();

    const btn = page.locator('#notifySection button');
    await expect(btn).toHaveText('Benachrichtigungen aktivieren');

    await btn.click();
    await expect(btn).toHaveText('Benachrichtigungen deaktivieren');
    expect(subscribeBody.subscription.endpoint).toBe('https://push.example/fake-endpoint');
    expect(subscribeBody.location).toMatchObject({ country: 'DE', dwd: 121, lgl: 'DEMUNC' }); // München, from stubMunichGeolocation
    expect(subscribeBody.locationName).toBe('München');

    await btn.click();
    await expect(btn).toHaveText('Benachrichtigungen aktivieren');
    expect(unsubscribeBody.subscription).toEqual(subscribeBody.subscription);
  });
  test('failed server unsubscribe still revokes the browser subscription and shows feedback', async ({ page }) => {
    await stubMunichGeolocation(page);
    await installPushMocks(page);
    await page.route('**/air-quality-api.open-meteo.com/**', route => route.fulfill({ json: OM_FIXTURE }));
    await page.route('**/dwd-api', route => route.abort());
    await page.route('**/lgl-api', route => route.abort());
    let attempts = 0;
    await page.route('**/.netlify/functions/subscribe', route => route.fulfill({
      status: ++attempts === 1 ? 409 : 200, json: { ok: true },
    }));
    await page.route('**/.netlify/functions/unsubscribe', route => route.fulfill({
      status: 503, json: { error: 'unavailable' },
    }));
    await page.goto('/');
    await expect(page.locator('.pollen-list')).toBeVisible();
    const btn = page.locator('#notifySection button');
    await btn.click();
    await expect(btn).toHaveText('Benachrichtigungen deaktivieren');
    expect(attempts).toBe(2);
    await btn.click();
    await expect(btn).toHaveText('Benachrichtigungen aktivieren');
    await expect(page.locator('#pushStatus')).toContainText('Auf diesem Gerät deaktiviert');
  });

});

test.describe('7-day forecast tabs', () => {
  test('renders one tab per forecast day and "Heute" stays reachable after scrolling to a later day', async ({ page }) => {
    // Regression test: the day-tabs strip used to be `justify-content:
    // flex-end`, which packs overflow toward the *start* of the container.
    // A plain LTR container can't scroll to negative scrollLeft, so once
    // there were more tabs than fit on screen, "Heute" (the first/leftmost
    // tab) became permanently unreachable — clicking it timed out because
    // its on-screen position was clipped away by the container's own
    // overflow, and the click landed on the page behind it instead.
    await stubMunichGeolocation(page);
    const om7 = { hourly: { time: Array.from({ length: 7 }, (_, i) => `2026-08-${17 + i}T00:00`), grass_pollen: Array(7).fill(9), alder_pollen: Array(7).fill(0), birch_pollen: Array(7).fill(0), mugwort_pollen: Array(7).fill(0), ragweed_pollen: Array(7).fill(0), olive_pollen: Array(7).fill(0) } };
    await page.route('**/air-quality-api.open-meteo.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(om7) }));
    await page.route('**/dwd-api', (route) => route.abort());
    await page.route('**/lgl-api', (route) => route.abort());

    await page.goto('/');
    await expect(page.locator('.pollen-list')).toBeVisible();
    await expect(page.locator('.day-tab')).toHaveCount(7);
    await expect(page.locator('.day-tab').first()).toHaveText(/Heute/);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const forecastBox = await page.locator('#dayTabs').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(forecastBox.scroll).toBeLessThanOrEqual(forecastBox.client + 1);

    // All seven days stay reachable on a phone-width forecast row.
    await page.locator('.day-tab').last().click();
    await expect(page.locator('.day-tab').last()).toHaveAttribute('aria-selected', 'true');

    // "Heute" must still be clickable after that, not stuck off-screen.
    await page.locator('.day-tab').first().click({ timeout: 5000 });
    await expect(page.locator('.day-tab').first()).toHaveAttribute('aria-selected', 'true');
  });
});

test.describe('season-aware "Kein Flug"', () => {
  test('splits pollens with no data into "in season" vs "outside its season" instead of lumping them together', async ({ page }) => {
    await stubMunichGeolocation(page);
    // Fixed to a date in August: mugwort (Jul–Sep) is in season but 0 here;
    // alder (Jan–Apr) is fully out of season.
    await page.addInitScript(() => {
      const RealDate = Date;
      class FixedDate extends RealDate {
        constructor(...args) { if (args.length === 0) return new RealDate(2026, 7, 17, 8, 0, 0); return new RealDate(...args); }
        static now() { return new RealDate(2026, 7, 17, 8, 0, 0).getTime(); }
      }
      window.Date = FixedDate;
    });
    const om = { hourly: { time: ['2026-08-17T00:00'], grass_pollen: [9], alder_pollen: [0], birch_pollen: [0], mugwort_pollen: [0], ragweed_pollen: [0], olive_pollen: [0] } };
    await page.route('**/air-quality-api.open-meteo.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(om) }));
    await page.route('**/dwd-api', (route) => route.abort());
    await page.route('**/lgl-api', (route) => route.abort());

    await page.goto('/');
    await expect(page.locator('.pollen-list')).toBeVisible();

    const groups = await page.locator('.no-pollen').allTextContents();
    const inSeason = groups.find((g) => g.includes('Kein Flug'));
    const outOfSeason = groups.find((g) => g.includes('Außerhalb der Saison'));
    expect(inSeason).toMatch(/Beifuß/); // mugwort: Jul–Sep, currently 0
    expect(outOfSeason).toMatch(/Erle/); // alder: Jan–Apr, out of season in August
  });
});

// A valid historical sample, rather than a bare overall category.
function historicalGrass(date, level, display, extra = {}) {
  const timestamp = date + 'T06:00:00Z';
  return { date, recordedAt: timestamp, pollens: { grass: { source: 'om', kind: 'forecast', level,
    display: String(display), unit: 'K/m³', pct: 30, timestamp }, ...extra } };
}

async function stubHistoryForecast(page, fixture = OM_FIXTURE, history = []) {
  await stubMunichGeolocation(page);
  await page.route('**/air-quality-api.open-meteo.com/**', route => route.fulfill({ json: fixture }));
  await page.route('**/dwd-api', route => route.abort());
  await page.route('**/lgl-api', route => route.abort());
  await page.route('**/.netlify/functions/history**', route => route.fulfill({ json: { history } }));
}
const trendDay = (page, date) => page.locator(`.trend-day[data-date="${date}"]`);
const trendDot = (page, date) => trendDay(page, date).locator('.trend-dot');

test.describe('calendar history independent of push', () => {
  test('shows actual calendar gaps and valid server samples alongside today’s local sample', async ({ page }) => {
    await stubHistoryForecast(page, OM_FIXTURE, [
      historicalGrass('2026-08-13', 'none', 0),
      historicalGrass('2026-08-15', 'low', 5),
      historicalGrass('2026-08-16', 'high', 80),
    ]);
    await page.goto('/');
    await expect(page.locator('.trend-dot')).toHaveCount(7);
    await expect(trendDot(page, '2026-08-13')).toHaveClass(/l-none/);
    await expect(trendDot(page, '2026-08-14')).toHaveClass(/unknown/);
    await expect(trendDot(page, '2026-08-16')).toHaveClass(/l-high/);
    await expect(trendDot(page, '2026-08-17')).toHaveClass(/l-high/);
    await expect(page.locator('.trend-hint')).not.toContainText('Benachrichtigungen aktivieren');
  });

  test('records today locally even when the history server has no data and push is unavailable', async ({ page }) => {
    await stubHistoryForecast(page);
    await page.goto('/');
    await expect(page.locator('.trend-dot')).toHaveCount(7);
    await expect(page.locator('.trend-dot.unknown')).toHaveCount(6);
    await expect(trendDot(page, '2026-08-17')).toHaveClass(/l-high/);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('pollenHistoryV1') || '[]'));
    expect(saved).toHaveLength(1);
    expect(saved[0].history[0].date).toBe('2026-08-17');
    expect(saved[0].history[0].pollens.grass.display).toBe('120');
    expect(saved[0].history[0].recordedAt).toContain('2026-08-17');
  });

  test('longer ranges compare dated symptoms with older pollen, without horizontal page overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => localStorage.setItem('pollenSymptomsV1', JSON.stringify([
      { date: '2026-07-26', severity: 'moderate', note: 'Augen jucken' },
      { date: '2026-06-01', severity: 'mild', note: 'länger her' },
    ])));
    await stubHistoryForecast(page, OM_FIXTURE, [
      historicalGrass('2026-07-26', 'medium', 45),
      historicalGrass('2026-06-01', 'low', 5),
    ]);
    await page.goto('/');
    await expect(page.locator('.trend-dot')).toHaveCount(7);
    await page.getByRole('button', { name: '30 Tage', exact: true }).click();
    await expect(page.locator('.trend-dot')).toHaveCount(30);
    await expect(trendDay(page, '2026-07-26').locator('.sym-dot')).toHaveClass(/s-moderate/);
    await expect(trendDot(page, '2026-07-26')).toHaveClass(/l-medium/);
    await trendDay(page, '2026-07-26').click();
    await expect(page.locator('.trend-detail')).toContainText('Augen jucken');
    await page.getByRole('button', { name: '90 Tage', exact: true }).click();
    await expect(page.locator('.trend-dot')).toHaveCount(90);
    await expect(trendDay(page, '2026-06-01').locator('.sym-dot')).toHaveClass(/s-mild/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    expect(await page.locator('.trend-scroll').evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    await page.getByRole('button', { name: '7 Tage', exact: true }).click();
    await expect(page.locator('.trend-dot')).toHaveCount(7);
  });

  test('per-pollen history changes independently of overall level and Alle resets it', async ({ page }) => {
    const current = { hourly: { time: ['2026-08-17T00:00'], grass_pollen: [45], birch_pollen: [0] } };
    const birch = date => ({ birch: { source: 'om', level: 'medium', display: '30', unit: 'K/m³',
      pct: 45, timestamp: date + 'T06:00:00Z' } });
    await stubHistoryForecast(page, current, [
      historicalGrass('2026-08-15', 'none', 0, birch('2026-08-15')),
      historicalGrass('2026-08-16', 'low', 5, birch('2026-08-16')),
    ]);
    await page.goto('/');
    await expect(trendDot(page, '2026-08-15')).toHaveClass(/l-medium/);
    const grassRow = page.locator('.p-row[data-pollen="grass"]');
    await grassRow.click();
    await expect(grassRow).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.trend-label')).toHaveText('Verlauf: Gräser');
    await expect(trendDot(page, '2026-08-15')).toHaveClass(/l-none/);
    await expect(trendDot(page, '2026-08-16')).toHaveClass(/l-low/);
    await page.locator('.trend-clear').click();
    await expect(page.locator('.trend-label')).toHaveText('Verlauf');
    await expect(grassRow).toHaveAttribute('aria-pressed', 'false');
    await expect(trendDot(page, '2026-08-15')).toHaveClass(/l-medium/);
    await grassRow.click();
    await grassRow.click();
    await expect(grassRow).toHaveAttribute('aria-pressed', 'false');
  });

  test('future forecast alone never creates a historical sample or a false zero', async ({ page }) => {
    await stubHistoryForecast(page, { hourly: { time: ['2026-08-18T00:00'], grass_pollen: [45] } });
    await page.goto('/');
    await expect(page.locator('.trend-empty')).toContainText('Noch kein Verlauf');
    await expect(page.locator('.trend-dot')).toHaveCount(0);
    await page.locator('.day-tab').nth(1).click();
    await page.locator('.p-row[data-pollen="grass"]').click();
    await expect(page.locator('.trend-label')).toHaveText('Verlauf: Gräser');
    await expect(page.locator('.trend-empty')).toContainText('auch ohne Benachrichtigungen');
    await expect(page.locator('.trend-dot')).toHaveCount(0);
  });

  test('local history survives a genuine offline shell reload and remains separated on a location switch', async ({ page, context }) => {
    await stubHistoryForecast(page);
    await page.goto('/');
    await expect(trendDot(page, '2026-08-17')).toHaveClass(/l-high/);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    // Force history and all other API calls to fail; no page-level shell routing.
    await page.unroute('**/.netlify/functions/history**');
    await page.route('**/.netlify/functions/history**', route => route.abort());
    await page.unroute('**/air-quality-api.open-meteo.com/**');
    await page.route('**/air-quality-api.open-meteo.com/**', route => route.abort());
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('.pollen-list')).toBeVisible();
    await expect(trendDot(page, '2026-08-17')).toHaveClass(/l-high/);
    await context.setOffline(false);
    await page.evaluate(() => { navigator.geolocation.getCurrentPosition = (_success, error) => error({ code: 1, message: 'denied' }); });
    await page.click('#chooseLocationBtn');
    await page.click('#geoBtn');
    await page.click('#openPickerBtn');
    await page.locator('.picker-pill', { hasText: 'Wien' }).click();
    await expect(page.locator('#locationName')).toHaveText('Wien');
    await expect(page.locator('.trend-empty')).toContainText('Noch kein Verlauf');
    await expect(page.locator('.trend-dot')).toHaveCount(0);
  });
});

test('missing frontend module triggers visible recovery instead of a stalled loading screen', async ({ page }) => {
  await page.route('**/app/ui/forecast.mjs', route => route.abort());
  await page.goto('/');
  await expect(page.locator('.state-view')).toContainText('App konnte nicht geladen werden');
  await expect(page.locator('.retry-btn')).toBeVisible();
});

test.describe('share button', () => {
  const om = { hourly: { time: ['2026-08-17T00:00'], grass_pollen: [45], alder_pollen: [0], birch_pollen: [0], mugwort_pollen: [0], ragweed_pollen: [0], olive_pollen: [0] } };

  test('uses the Web Share API when available, with the current level and location in the text', async ({ page }) => {
    await stubMunichGeolocation(page);
    await page.addInitScript(() => {
      window.__shareCalls = [];
      navigator.share = (data) => { window.__shareCalls.push(data); return Promise.resolve(); };
    });
    await page.route('**/air-quality-api.open-meteo.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(om) }));
    await page.route('**/dwd-api', (route) => route.abort());
    await page.route('**/lgl-api', (route) => route.abort());
    await page.route('**/.netlify/functions/history**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ history: [] }) }));

    await page.goto('/');
    await expect(page.locator('.pollen-list')).toBeVisible();
    await page.locator('#shareBtn').click();

    const calls = await page.evaluate(() => window.__shareCalls);
    expect(calls).toHaveLength(1);
    expect(calls[0].text).toMatch(/München/);
    expect(calls[0].text).toMatch(/Gräser/); // dominant pollen at grass=45 K/m³
    expect(calls[0].url).toBe('https://pollen-check.netlify.app/');
  });

  test('falls back to the clipboard when the Web Share API is unavailable', async ({ page }) => {
    await stubMunichGeolocation(page);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
      window.__clipboardText = null;
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: (t) => { window.__clipboardText = t; return Promise.resolve(); } },
        configurable: true,
      });
    });
    await page.route('**/air-quality-api.open-meteo.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(om) }));
    await page.route('**/dwd-api', (route) => route.abort());
    await page.route('**/lgl-api', (route) => route.abort());
    await page.route('**/.netlify/functions/history**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ history: [] }) }));

    await page.goto('/');
    await expect(page.locator('.pollen-list')).toBeVisible();
    await page.locator('#shareBtn').click();

    await expect(page.locator('#shareBtn')).toHaveText('Kopiert!');
    const text = await page.evaluate(() => window.__clipboardText);
    expect(text).toMatch(/München/);
    expect(text).toMatch(/https:\/\/pollen-check\.netlify\.app\//);
  });
});

test.describe('rain hint', () => {
  // Fixed clock so "today" in the app matches the fixture's first day —
  // the hint's wording ("heute" vs "an diesem Tag") depends on that match.
  async function fixClock(page) {
    await page.addInitScript(() => {
      const RealDate = Date;
      class FixedDate extends RealDate {
        constructor(...args) { if (args.length === 0) return new RealDate(2026, 7, 17, 8, 0, 0); return new RealDate(...args); }
        static now() { return new RealDate(2026, 7, 17, 8, 0, 0).getTime(); }
      }
      window.Date = FixedDate;
    });
  }

  // grass=45 K/m³ (an active, non-'none' level) on both forecast days —
  // isolates the test to the rain/no-rain difference between the two days
  // rather than the "level is already none" suppression tested separately below.
  const om2day = { hourly: { time: ['2026-08-17T00:00', '2026-08-18T00:00'], grass_pollen: [45, 45], alder_pollen: [0, 0], birch_pollen: [0, 0], mugwort_pollen: [0, 0], ragweed_pollen: [0, 0], olive_pollen: [0, 0] } };

  test('shows the hint on a rainy day with active pollen, hides it on a dry day, and doesn\'t block the pollen render', async ({ page }) => {
    await stubMunichGeolocation(page);
    await fixClock(page);
    await page.route('**/air-quality-api.open-meteo.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(om2day) }));
    await page.route('**/dwd-api', (route) => route.abort());
    await page.route('**/lgl-api', (route) => route.abort());
    await page.route('**/.netlify/functions/history**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ history: [] }) }));
    const weather = { daily: { time: ['2026-08-17', '2026-08-18'], precipitation_sum: [5.2, 0] } };
    await page.route('**/api.open-meteo.com/v1/forecast**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(weather) }));

    await page.goto('/');
    // The pollen list must render right away, without waiting on the
    // (separately-fetched, non-critical) weather data.
    await expect(page.locator('.pollen-list')).toBeVisible();

    await expect(page.locator('.rain-hint')).toBeVisible();
    await expect(page.locator('.rain-hint')).toContainText('Regen heute erwartet');

    await page.locator('.day-tab').nth(1).click(); // "Morgen" — dry
    await expect(page.locator('.rain-hint')).toHaveCount(0);
  });

  test('no hint when the forecasted rain is below the threshold', async ({ page }) => {
    await stubMunichGeolocation(page);
    await fixClock(page);
    const om = { hourly: { time: ['2026-08-17T00:00'], grass_pollen: [45], alder_pollen: [0], birch_pollen: [0], mugwort_pollen: [0], ragweed_pollen: [0], olive_pollen: [0] } };
    await page.route('**/air-quality-api.open-meteo.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(om) }));
    await page.route('**/dwd-api', (route) => route.abort());
    await page.route('**/lgl-api', (route) => route.abort());
    await page.route('**/.netlify/functions/history**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ history: [] }) }));
    const weather = { daily: { time: ['2026-08-17'], precipitation_sum: [0.4] } }; // below RAIN_THRESHOLD_MM (1mm)
    await page.route('**/api.open-meteo.com/v1/forecast**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(weather) }));

    await page.goto('/');
    await expect(page.locator('.pollen-list')).toBeVisible();
    await page.waitForTimeout(400); // let the fire-and-forget weather fetch resolve
    await expect(page.locator('.rain-hint')).toHaveCount(0);
  });

  test('no hint when the pollen level is already "none", even with plenty of rain forecasted', async ({ page }) => {
    await stubMunichGeolocation(page);
    await fixClock(page);
    const omZero = { hourly: { time: ['2026-08-17T00:00'], grass_pollen: [0], alder_pollen: [0], birch_pollen: [0], mugwort_pollen: [0], ragweed_pollen: [0], olive_pollen: [0] } };
    await page.route('**/air-quality-api.open-meteo.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(omZero) }));
    await page.route('**/dwd-api', (route) => route.abort());
    await page.route('**/lgl-api', (route) => route.abort());
    await page.route('**/.netlify/functions/history**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ history: [] }) }));
    const weather = { daily: { time: ['2026-08-17'], precipitation_sum: [10] } };
    await page.route('**/api.open-meteo.com/v1/forecast**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(weather) }));

    await page.goto('/');
    await expect(page.locator('.pollen-list')).toBeVisible();
    await page.waitForTimeout(400);
    await expect(page.locator('.rain-hint')).toHaveCount(0);
  });
});

test.describe('manual location and a failed GPS refresh', () => {
  const om = { hourly: { time: ['2026-08-17T00:00'], grass_pollen: [9], alder_pollen: [0], birch_pollen: [0], mugwort_pollen: [0], ragweed_pollen: [0], olive_pollen: [0] } };

  test('a manually chosen city survives the next visit even if GPS would say somewhere else', async ({ page }) => {
    const pollenKeys = ['hazel', 'alder', 'ash', 'birch', 'plane', 'olive', 'grass', 'rye', 'mugwort', 'ragweed'];
    await page.addInitScript((keys) => {
      window.__geoCalls = 0;
      navigator.geolocation.getCurrentPosition = () => { window.__geoCalls += 1; };
      localStorage.setItem('pollenCacheV1', JSON.stringify({
        locationKey: 'vienna',
        locationSource: 'manual',
        customCoords: null,
        data: [0, 1, 2].map((i) => ({
          date: `2026-08-1${7 + i}`,
          pollens: Object.fromEntries(keys.map((k) => [k, null])),
        })),
        dataTimestamp: null,
        locationName: 'Wien',
        savedAt: Date.now(),
      }));
    }, pollenKeys);
    await page.route('**/air-quality-api.open-meteo.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(om) }));
    await page.route('**/dwd-api', (route) => route.abort());
    await page.route('**/lgl-api', (route) => route.abort());
    await page.route('**/.netlify/functions/history**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ history: [] }) }));

    await page.goto('/');
    await expect(page.locator('.pollen-list')).toBeVisible();
    await expect(page.locator('#locationName')).toHaveText('Wien');
    await page.waitForTimeout(400);
    await expect(page.locator('#locationName')).toHaveText('Wien');
    expect(await page.evaluate(() => window.__geoCalls)).toBe(0);
  });

  test('a failed refresh keeps the forecast and still offers another city', async ({ page }) => {
    await stubMunichGeolocation(page);
    await page.route('**/air-quality-api.open-meteo.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(om) }));
    await page.route('**/dwd-api', (route) => route.abort());
    await page.route('**/lgl-api', (route) => route.abort());
    await page.route('**/.netlify/functions/history**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ history: [] }) }));
    await page.route('**/api.open-meteo.com/v1/forecast**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ daily: { time: ['2026-08-17'], precipitation_sum: [0] } }) }));
    await page.route('**/nominatim.openstreetmap.org/**', (route) => route.abort());

    await page.goto('/');
    await expect(page.locator('.pollen-list')).toBeVisible();
    await expect(page.locator('#locationName')).toHaveText('München');

    await page.evaluate(() => {
      navigator.geolocation.getCurrentPosition = (_success, error) => {
        error({ code: 1, message: 'denied' });
      };
    });
    await page.click('#chooseLocationBtn');
    await page.click('#geoBtn');

    await expect(page.locator('.pollen-list')).toBeVisible();
    await expect(page.locator('.location-picker')).toHaveCount(0);
    await expect(page.locator('#geoFailBanner')).toContainText('letzte Ansicht bleibt erhalten');
    await expect(page.locator('#locationName')).toHaveText('München');

    await page.click('#openPickerBtn');
    await expect(page.locator('.location-picker')).toBeVisible();
    await page.locator('.picker-pill', { hasText: 'Wien' }).click();
    await expect(page.locator('#locationName')).toHaveText('Wien');
    await expect(page.locator('.pollen-list')).toBeVisible();
  });

  test('a nearby ePIN station is named, and its reading is the number on the row', async ({ page }) => {
    await stubMunichGeolocation(page);
    // Open-Meteo would call this medium / 45. ePIN's own scale calls 180 high.
    // The row must follow ePIN for both, not mix them.
    const om = { hourly: { time: ['2026-08-17T00:00'], grass_pollen: [45], alder_pollen: [0], birch_pollen: [0], mugwort_pollen: [0], ragweed_pollen: [0], olive_pollen: [0] } };
    const lgl = { measurements: [{ location: 'DEMUNC', polle: 'Poaceae', data: [{ value: 180, to: Date.parse('2026-08-17T05:00:00Z') / 1000 }] }] };
    await page.route('**/air-quality-api.open-meteo.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(om) }));
    await page.route('**/lgl-api', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(lgl) }));
    await page.route('**/dwd-api', (route) => route.abort());
    await page.route('**/nominatim.openstreetmap.org/**', (route) => route.abort());
    await page.route('**/.netlify/functions/history**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ history: [] }) }));

    await page.goto('/');
    const grass = page.locator('.p-row[data-pollen="grass"]');
    await expect(grass).toBeVisible();
    await expect(grass).toHaveClass(/l-high/);
    await expect(grass.locator('.p-val')).toContainText('180');
    await expect(page.locator('.stand-line')).toContainText('LGL Bayern ePIN (München)');
  });
});

test.describe('data quality and source transparency', () => {
  const posix = (s) => Date.parse(s) / 1000;
  const oldDwd = { last_update: '2026-08-15 11:00', content: [
    { partregion_id: 121, Pollen: { Graeser: { today: '3', tomorrow: '3', dayafter_to: '3' } } },
  ] };
  const oldLgl = { measurements: [{ location: 'DEMUNC', polle: 'Poaceae', data: [
    { value: 5000, to: posix('2026-08-16T18:00:00Z') },
  ] }] };

  test('stale providers fall back to valid model values, real zero and missing stay distinct', async ({ page }) => {
    await stubMunichGeolocation(page);
    await page.route('**/dwd-api', route => route.fulfill({ json: oldDwd }));
    await page.route('**/lgl-api', route => route.fulfill({ json: oldLgl }));
    await page.route('**/air-quality-api.open-meteo.com/**', route => route.fulfill({ json: {
      hourly: { time: [posix('2026-08-17T06:00:00Z')], grass_pollen: [45], birch_pollen: [0], ragweed_pollen: [null] },
    } }));
    await page.goto('/');
    const row = page.locator('.p-row[data-pollen="grass"]');
    await expect(row.locator('.p-val')).toContainText('45');
    await expect(row.locator('.p-source')).toContainText('OM · Modell');
    await expect(row.locator('.p-source')).toContainText('Teilwerte');
    await expect(page.locator('.quality-coverage')).toHaveText('2/10 Pollenarten mit aktuellen Werten');
    await expect(page.locator('.missing-pollen')).toContainText('Ambrosia');
    await expect(page.locator('.missing-pollen')).not.toContainText('Birke');
    await expect(page.locator('.no-pollen:not(.missing-pollen)')).toContainText('Birke');
    await expect(page.locator('.stand-line')).toContainText('LGL Bayern ePIN (München): keine aktuellen/verwertbaren Werte');
    await expect(page.locator('.stand-line')).toContainText('DWD: keine aktuellen/verwertbaren Werte');
    await expect(page.locator('.stand-line')).toContainText('Modelllaufzeit nicht bekannt');
  });

  test('mixed-source view names actual measurement/prognosis and does not apply measurement to tomorrow', async ({ page }) => {
    await stubMunichGeolocation(page);
    await page.route('**/dwd-api', route => route.fulfill({ json: {
      last_update: '2026-08-17 07:00', content: [{ partregion_id: 121, Pollen: {
        Birke: { today: '2', tomorrow: '1' },
        Graeser: { today: '1', tomorrow: '2' },
      } }],
    } }));
    await page.route('**/lgl-api', route => route.fulfill({ json: { measurements: [
      { location: 'DEMUNC', polle: 'Poaceae', data: [{ value: 180, to: posix('2026-08-17T05:00:00Z') }] },
    ] } }));
    await page.route('**/air-quality-api.open-meteo.com/**', route => route.fulfill({ json: {
      hourly: { time: [posix('2026-08-17T06:00:00Z'), posix('2026-08-18T06:00:00Z')], olive_pollen: [20, 15] },
    } }));
    await page.goto('/');
    await expect(page.locator('.p-row[data-pollen="grass"] .p-source')).toContainText('ePIN · Messung');
    await expect(page.locator('.p-row[data-pollen="birch"] .p-source')).toContainText('DWD · Prognose');
    await expect(page.locator('.p-row[data-pollen="olive"] .p-source')).toContainText('OM · Modell');
    await expect(page.locator('.stand-line')).toContainText('Messung bis');
    await expect(page.locator('.stand-line')).toContainText('Prognose vom');
    await page.locator('.day-tab').nth(1).click();
    await expect(page.locator('.p-row[data-pollen="grass"] .p-source')).toContainText('DWD · Prognose');
    await expect(page.locator('.stand-line')).not.toContainText('Messung bis');
  });

  test('missing today is not replaced by tomorrow, and empty future tab is not low risk', async ({ page }) => {
    await stubMunichGeolocation(page);
    await page.route('**/dwd-api', route => route.abort());
    await page.route('**/lgl-api', route => route.abort());
    await page.route('**/air-quality-api.open-meteo.com/**', route => route.fulfill({ json: {
      hourly: { time: [posix('2026-08-18T06:00:00Z')], grass_pollen: [45] },
    } }));
    await page.goto('/');
    await expect(page.locator('.hero-level')).toHaveText('Keine Daten');
    await expect(page.locator('.p-row')).toHaveCount(0);
    await page.locator('.day-tab').nth(1).click();
    await expect(page.locator('.p-row[data-pollen="grass"] .p-val')).toContainText('45');
    await page.locator('.day-tab').nth(2).click();
    await expect(page.locator('.hero-level')).toHaveText('Keine Daten');
    await expect(page.locator('.quality-coverage')).toHaveText('0/10 Pollenarten mit aktuellen Werten');
  });

  test('offline cache is labelled, expired measurement and expired forecast are hidden', async ({ page }) => {
    await stubMunichGeolocation(page);
    let offline = false;
    await page.route('**/dwd-api', route => route.abort());
    await page.route('**/lgl-api', route => offline ? route.abort() : route.fulfill({ json: { measurements: [
      { location: 'DEMUNC', polle: 'Poaceae', data: [{ value: 180, to: posix('2026-08-17T05:00:00Z') }] },
    ] } }));
    await page.route('**/air-quality-api.open-meteo.com/**', route => offline ? route.abort() : route.fulfill({ json: {
      hourly: { time: [posix('2026-08-17T06:00:00Z'), posix('2026-08-18T06:00:00Z'), posix('2026-08-19T06:00:00Z')],
        birch_pollen: [100, 100, 100] },
    } }));
    await page.goto('/');
    await expect(page.locator('.p-row[data-pollen="grass"] .p-source')).toContainText('Messung');
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('pollenCacheV1'))?.dataLocationKey)).toBeTruthy();
    offline = true;
    await page.clock.setFixedTime(new Date('2026-08-17T16:00:00Z'));
    await page.reload();
    await expect(page.locator('.stand-line')).toContainText('Zwischengespeicherte Ansicht');
    await expect(page.locator('.p-row[data-pollen="grass"]')).toHaveCount(0);
    await expect(page.locator('.p-row[data-pollen="birch"]')).toBeVisible();
    await page.clock.setFixedTime(new Date('2026-08-19T01:00:00Z'));
    await page.reload();
    await expect(page.locator('.hero-level')).toHaveText('Keine Daten');
    await expect(page.locator('.p-row')).toHaveCount(0);
    await expect(page.locator('.stand-line')).toContainText('Abgelaufene Werte werden ausgeblendet');
  });

  test('failed lookup after city change cannot show cached values under the new city', async ({ page }) => {
    await stubMunichGeolocation(page);
    let fail = false;
    await page.route('**/dwd-api', route => route.abort());
    await page.route('**/lgl-api', route => route.abort());
    await page.route('**/air-quality-api.open-meteo.com/**', route => fail ? route.abort() : route.fulfill({ json: OM_FIXTURE }));
    await page.goto('/');
    await expect(page.locator('.p-row[data-pollen="grass"]')).toBeVisible();
    fail = true;
    await page.evaluate(() => { navigator.geolocation.getCurrentPosition = (_success, error) => error({ code: 1 }); });
    await page.click('#chooseLocationBtn');
    await page.click('#geoBtn');
    await page.click('#openPickerBtn');
    await page.locator('.picker-pill', { hasText: 'Wien' }).click();
    await expect(page.locator('#locationName')).toHaveText('Wien');
    await expect(page.locator('.state-view')).toContainText('Keine aktuellen Pollendaten verfügbar');
    await expect(page.locator('.p-row')).toHaveCount(0);
    const cachedLocation = await page.evaluate(() => JSON.parse(localStorage.getItem('pollenCacheV1')).locationKey);
    expect(cachedLocation).toBe('munich');
  });
});

test('Phase 4: compact dashboard fits narrow phones, offers manual location and health on demand', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await stubMunichGeolocation(page);
  await page.route('**/dwd-api', route => route.abort());
  await page.route('**/lgl-api', route => route.abort());
  await page.route('**/air-quality-api.open-meteo.com/**', route => route.fulfill({ json: OM_FIXTURE }));
  let healthRequests = 0;
  await page.route('**/.netlify/functions/health', route => {
    healthRequests++;
    return route.fulfill({ status: 503, json: { version: 1, status: 'attention',
      jobs: { 'check-pollen': { status: 'stale' }, 'collect-history': { status: 'healthy' } },
      sources: { om: 'available', dwd: 'mixed', lgl: 'not-checked' } } });
  });
  await page.goto('/');
  await expect(page.locator('.hero-level')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await expect(page.locator('.tab-level').first()).not.toHaveText('Keine Daten');
  await page.locator('#chooseLocationBtn').click();
  await expect(page.locator('#locationDialog')).toBeVisible();
  await page.locator('#locationDialog').getByRole('button', { name: 'Wien', exact: true }).click();
  await expect(page.locator('#locationName')).toHaveText('Wien');
  await expect(page.locator('.hero-level')).toBeVisible();
  expect(healthRequests).toBe(0);
  await page.locator('#healthSettings summary').click();
  await page.locator('#healthCheckBtn').click();
  await expect(page.locator('#healthResult')).toContainText('Letzter Lauf überfällig');
  expect(healthRequests).toBe(1);
  await page.setViewportSize({ width: 1280, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
});

test('Verdant: mobile navigation preserves diary draft and opens source and allergen settings', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubMunichGeolocation(page);
  await page.route('**/dwd-api', route => route.abort());
  await page.route('**/lgl-api', route => route.abort());
  await page.route('**/air-quality-api.open-meteo.com/**', route => route.fulfill({ json: OM_FIXTURE }));
  await page.goto('/');
  await expect(page.locator('.hero-level')).toBeVisible();
  expect((await page.request.get('/assets/botanical/hero-spring.webp')).ok()).toBe(true);
  expect((await page.request.get('/assets/fonts/PlusJakartaSans-Variable.woff2')).ok()).toBe(true);
  await expect(page.locator('#chooseLocationBtn')).toBeVisible();
  await expect(page.locator('.location-actions')).toHaveCount(0);
  await expect(page.locator('.data-notice').first()).toBeVisible();
  await expect(page.locator('.source-details')).not.toHaveAttribute('open', '');
  await page.locator('.source-details summary').click();
  await expect(page.locator('.source-details')).toHaveAttribute('open', '');
  const diary = page.locator('#sectionNav a[href="#dashboardSide"]');
  await diary.click();
  await expect(diary).toHaveAttribute('aria-current', 'location');
  await expect(page.locator('.sym-note')).toBeInViewport();
  await page.locator('.sym-note').fill('Heute unterwegs.');
  await page.locator('#sectionNav a[href="#appHeader"]').click();
  await diary.click();
  await expect(page.locator('.sym-note')).toHaveValue('Heute unterwegs.');
  await page.locator('.filter-link').click();
  await expect(page.locator('#allergenSettings')).toHaveAttribute('open', '');
  await page.locator('#sectionNav a[href="#settings"]').click();
  await page.locator('#themeToggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.locator('#themeToggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
