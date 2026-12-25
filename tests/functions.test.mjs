// Exercises the real netlify/functions/*.mjs handlers (request parsing,
// blob key hashing, grouping-by-location, snapshot diffing) against a fake
// in-memory @netlify/blobs store and a fake web-push, so this runs without
// real Netlify infra, real secrets, or an actual push endpoint. Requires
// --experimental-test-module-mocks (Node 22.3+) — see package.json's
// "test" script.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH } from 'node:crypto';
const ecdh = createECDH('prime256v1');
const keys = { p256dh: ecdh.generateKeys().toString('base64url'), auth: Buffer.alloc(16, 1).toString('base64url') };
const endpoint = (id) => 'https://fcm.googleapis.com/fcm/send/' + id;
const subscription = (id) => ({ endpoint: endpoint(id), keys });
const berlinDate = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());

// Never real secrets: web-push itself is mocked out below (setVapidDetails
// is a no-op), so these values only need to be present, not valid.
process.env.VAPID_SUBJECT = 'mailto:test@example.com';
process.env.VAPID_PUBLIC_KEY = 'test-public-key';
process.env.VAPID_PRIVATE_KEY = 'test-private-key';

// ── Fake in-memory blob store, matching @netlify/blobs' interface ──
const stores = new Map();
let nextEtag = 0;
let failSnapshotFinal = false;
let failHistoryWrite = false;
function fakeGetStore(name) {
  if (!stores.has(name)) stores.set(name, new Map());
  const data = stores.get(name);
  return {
    async setJSON(key, value, options = {}) {
      const current = data.get(key);
      if ((options.onlyIfNew && current) || (options.onlyIfMatch && current?.etag !== options.onlyIfMatch)) return { modified: false };
      if (failHistoryWrite && name === 'pollen-history') throw new Error('simulated unavailable history store');
      if (failSnapshotFinal && name === 'pollen-snapshots' && current?.data?.pending && !value.pending) {
        failSnapshotFinal = false;
        throw new Error('simulated interruption after sending');
      }
      const etag = String(++nextEtag);
      data.set(key, { data: structuredClone(value), etag });
      return { modified: true, etag };
    },
    async get(key, _opts) { return data.has(key) ? structuredClone(data.get(key).data) : null; },
    async getWithMetadata(key) { return data.has(key) ? structuredClone(data.get(key)) : null; },
    async delete(key) { data.delete(key); },
    async list() { return { blobs: [...data.keys()].map((key) => ({ key })) }; },
  };
}

const sentPushes = [];
const failEndpoints = new Set();
const expiredEndpoints = new Set();
const fakeWebpush = {
  setVapidDetails() {},
  async sendNotification(subscription, payload) {
    if (expiredEndpoints.has(subscription.endpoint)) throw Object.assign(new Error('expired'), { statusCode: 410 });
    if (failEndpoints.has(subscription.endpoint)) {
      const err = new Error('push failed');
      err.statusCode = 500;
      throw err;
    }
    sentPushes.push({ subscription, payload: JSON.parse(payload) });
  },
};

mock.module('@netlify/blobs', { namedExports: { getStore: fakeGetStore, getDeployStore: (name) => fakeGetStore('preview:' + name) } });
mock.module('web-push', { defaultExport: fakeWebpush });

const { default: subscribeHandler } = await import('../netlify/functions/subscribe.mjs');
const { default: unsubscribeHandler } = await import('../netlify/functions/unsubscribe.mjs');
const { default: checkPollenHandler } = await import('../netlify/functions/check-pollen.mjs');
const { default: historyHandler } = await import('../netlify/functions/history.mjs');

function getRequest(url) {
  return new Request(url, { method: 'GET' });
}

function jsonRequest(body, method = 'POST') {
  const init = { method, headers: { 'Content-Type': 'application/json' } };
  if (method !== 'GET' && method !== 'HEAD') init.body = JSON.stringify(body);
  return new Request('http://localhost/x', init);
}

test('subscribe: rejects malformed payloads', async () => {
  const res = await subscribeHandler(jsonRequest({ subscription: {} }));
  assert.equal(res.status, 400);
});

test('subscribe: rejects non-POST', async () => {
  const res = await subscribeHandler(jsonRequest({}, 'GET'));
  assert.equal(res.status, 405);
});

test('subscribe: stores a valid subscription and sends a confirmation push', async () => {
  sentPushes.length = 0;
  const payload = {
    subscription: subscription('abc'),
    location: { lat: 48.4320, lon: 12.9386, country: 'DE', dwd: 122, lgl: 'DEALTO' },
    locationName: 'Pfarrkirchen',
  };
  const res = await subscribeHandler(jsonRequest(payload));
  assert.equal(res.status, 200);

  const store = fakeGetStore('push-subscriptions');
  const { blobs } = await store.list();
  assert.equal(blobs.length, 1);
  const stored = await store.get(blobs[0].key);
  assert.equal(stored.locationName, 'Pfarrkirchen');
  assert.equal(stored.location.lat, 48.4320);
  assert.equal(stored.allergens, null); // omitted field = every pollen

  assert.equal(sentPushes.length, 1);
  assert.match(sentPushes[0].payload.body, /Pfarrkirchen/);
});

test('unsubscribe: removes a previously stored subscription', async () => {
  const store = fakeGetStore('push-subscriptions');
  const before = (await store.list()).blobs.length;
  assert.equal(before, 1);

  const res = await unsubscribeHandler(jsonRequest({ subscription: subscription('abc') }));
  assert.equal(res.status, 200);

  const after = (await store.list()).blobs.length;
  assert.equal(after, 0);
});

test('check-pollen: end-to-end with a real fetch mock — first run sets baseline, no push', async () => {
  const subsStore = fakeGetStore('push-subscriptions');
  await subsStore.setJSON('sub1', {
    subscription: subscription('xyz'),
    location: { lat: 48.1351, lon: 11.5820, country: 'DE', dwd: 121, lgl: null },
    locationName: 'München',
  });

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('opendata.dwd.de')) {
      return { ok: true, json: async () => ({ last_update: '2026-08-17 11:00', content: [] }) };
    }
    if (String(url).includes('air-quality-api.open-meteo.com')) {
      return {
        ok: true,
        json: async () => ({
          hourly: {
            time: [berlinDate() + 'T12:00:00'],
            grass_pollen: [9], alder_pollen: [0], birch_pollen: [0],
            mugwort_pollen: [0], ragweed_pollen: [0], olive_pollen: [0],
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ measurements: [] }) };
  };

  sentPushes.length = 0;
  const res = await checkPollenHandler();
  globalThis.fetch = realFetch;

  assert.equal(res.status, 200);
  const results = await res.json();
  assert.equal(results[0].status, 'baseline-set');
  assert.equal(sentPushes.length, 0, 'no push on first-ever check (cold start)');

  const snapStore = fakeGetStore('pollen-snapshots');
  const { blobs } = await snapStore.list();
  assert.equal(blobs.length, 1);
});

test('check-pollen: second run with a changed value sends a push with the new value', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('opendata.dwd.de')) {
      return { ok: true, json: async () => ({ last_update: '2026-08-17 11:00', content: [] }) };
    }
    if (String(url).includes('air-quality-api.open-meteo.com')) {
      return {
        ok: true,
        json: async () => ({
          hourly: {
            time: [berlinDate() + 'T12:00:00'],
            grass_pollen: [45], alder_pollen: [0], birch_pollen: [0], // grass changed 9 -> 45
            mugwort_pollen: [0], ragweed_pollen: [0], olive_pollen: [0],
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ measurements: [] }) };
  };

  sentPushes.length = 0;
  const res = await checkPollenHandler();
  globalThis.fetch = realFetch;

  const results = await res.json();
  assert.equal(results[0].status, 'notified');
  assert.equal(sentPushes.length, 1);
  assert.match(sentPushes[0].payload.body, /Gräser/);
  assert.match(sentPushes[0].payload.body, /45 K\/m³/);
  assert.match(sentPushes[0].payload.body, /OM Modell/);
  console.log('Notification sent:', sentPushes[0].payload);
});

test('check-pollen: a further rise or a same-level wiggle the same day does not notify again', async () => {
  // The München subscription above was just notified for grass low → medium.
  // One pollen, one push per day — even if it later climbs another bucket.
  const realFetch = globalThis.fetch;
  const respond = (grass) => async (url) => {
    if (String(url).includes('opendata.dwd.de')) {
      return { ok: true, json: async () => ({ last_update: '2026-08-17 11:00', content: [] }) };
    }
    if (String(url).includes('air-quality-api.open-meteo.com')) {
      return {
        ok: true,
        json: async () => ({
          hourly: {
            time: [berlinDate() + 'T12:00:00'],
            grass_pollen: [grass], alder_pollen: [0], birch_pollen: [0],
            mugwort_pollen: [0], ragweed_pollen: [0], olive_pollen: [0],
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ measurements: [] }) };
  };

  sentPushes.length = 0;
  globalThis.fetch = respond(48); // still medium
  let res = await checkPollenHandler();
  globalThis.fetch = realFetch;
  assert.equal((await res.json())[0].status, 'no-change');
  assert.equal(sentPushes.length, 0);

  globalThis.fetch = respond(250); // very-high, second increase today
  res = await checkPollenHandler();
  globalThis.fetch = realFetch;
  assert.equal((await res.json())[0].status, 'no-change');
  assert.equal(sentPushes.length, 0);
});

test('check-pollen: a failed delivery does not advance the snapshot, and the retry does not double-send', async () => {
  const subsStore = fakeGetStore('push-subscriptions');
  await subsStore.setJSON('sub-retry', {
    subscription: subscription('retry'),
    location: { lat: 47.07, lon: 15.44, country: 'AT', dwd: null, lgl: null },
    locationName: 'Graz',
  });
  await subsStore.setJSON('sub-retry-2', {
    subscription: subscription('retry-2'),
    location: { lat: 47.07, lon: 15.44, country: 'AT', dwd: null, lgl: null },
    locationName: 'Graz',
  });

  const realFetch = globalThis.fetch;
  const respond = (grass) => async (url) => {
    if (String(url).includes('air-quality-api.open-meteo.com')) {
      return {
        ok: true,
        json: async () => ({
          hourly: {
            time: [berlinDate() + 'T12:00:00'],
            grass_pollen: [grass], alder_pollen: [0], birch_pollen: [0],
            mugwort_pollen: [0], ragweed_pollen: [0], olive_pollen: [0],
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ last_update: '2026-08-17 11:00', content: [], measurements: [] }) };
  };

  globalThis.fetch = respond(0);
  await checkPollenHandler(); // baseline
  globalThis.fetch = realFetch;

  failEndpoints.add(endpoint('retry')); // the other Graz subscriber still succeeds
  const grazPushes = () => sentPushes.filter((p) => p.payload.title.includes('Graz'));
  sentPushes.length = 0;
  globalThis.fetch = respond(45);
  let res = await checkPollenHandler();
  globalThis.fetch = realFetch;
  const failed = (await res.json()).find((r) => String(r.sig).startsWith('47.07'));
  assert.equal(failed.status, 'delivery-failed');
  assert.equal(grazPushes().length, 1);

  failEndpoints.clear();
  sentPushes.length = 0;
  globalThis.fetch = respond(45);
  res = await checkPollenHandler();
  globalThis.fetch = realFetch;
  const retried = (await res.json()).find((r) => String(r.sig).startsWith('47.07'));
  assert.equal(retried.status, 'notified');
  assert.equal(grazPushes().length, 1, 'only the subscriber who missed the first attempt');
  assert.equal(grazPushes()[0].subscription.endpoint, endpoint('retry'));
});

test('check-pollen: allergen filter drops unrelated rises, and a far ePIN station is not used', async () => {
  const subsStore = fakeGetStore('push-subscriptions');
  await subsStore.setJSON('sub-birch-only', {
    subscription: subscription('birch-only'),
    location: { lat: 48.2082, lon: 16.3738, country: 'AT', dwd: null, lgl: null },
    locationName: 'Wien',
    allergens: ['birch'],
  });
  // Ingolstadt used to be pinned to the Munich trap (~70 km). A spike at
  // DEMUNC must not become this city's forecast.
  await subsStore.setJSON('sub-ingolstadt', {
    subscription: subscription('ingolstadt'),
    location: { lat: 48.7665, lon: 11.4258, country: 'DE', dwd: 121, lgl: 'DEMUNC' },
    locationName: 'Ingolstadt',
  });

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('epin.lgl')) {
      return {
        ok: true,
        json: async () => ({
          measurements: [{ location: 'DEMUNC', polle: 'Poaceae', data: [{ value: 5000, to: 1 }] }],
        }),
      };
    }
    if (u.includes('air-quality-api.open-meteo.com')) {
      const lat = Number(new URL(u).searchParams.get('latitude'));
      const birch = lat > 48.5 ? 0 : 0; // both baseline
      return {
        ok: true,
        json: async () => ({
          hourly: {
            time: [berlinDate() + 'T12:00:00'],
            grass_pollen: [0], alder_pollen: [0], birch_pollen: [birch],
            mugwort_pollen: [0], ragweed_pollen: [0], olive_pollen: [0],
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ last_update: '2026-08-17 11:00', content: [] }) };
  };
  await checkPollenHandler();
  globalThis.fetch = realFetch;

  sentPushes.length = 0;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('epin.lgl')) {
      return {
        ok: true,
        json: async () => ({
          measurements: [{ location: 'DEMUNC', polle: 'Poaceae', data: [{ value: 5000, to: 1 }] }],
        }),
      };
    }
    if (u.includes('air-quality-api.open-meteo.com')) {
      const lat = Number(new URL(u).searchParams.get('latitude'));
      const isVienna = lat < 48.5;
      return {
        ok: true,
        json: async () => ({
          hourly: {
            time: [berlinDate() + 'T12:00:00'],
            // Vienna: grass rises (not in this subscriber's allergens), birch stays none.
            // Ingolstadt: grass stays 0. If DEMUNC were applied it would be very-high.
            grass_pollen: [isVienna ? 45 : 0], alder_pollen: [0], birch_pollen: [0],
            mugwort_pollen: [0], ragweed_pollen: [0], olive_pollen: [0],
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ last_update: '2026-08-17 11:00', content: [] }) };
  };
  await checkPollenHandler();
  globalThis.fetch = realFetch;
  assert.equal(sentPushes.length, 0);

  const historyRes = await historyHandler(getRequest('http://localhost/x?lat=48.7665&lon=11.4258'));
  const { history } = await historyRes.json();
  assert.equal(history.at(-1).pollens.grass.level, 'none');
  assert.notEqual(history.at(-1).pollens.grass.source, 'lgl');

  sentPushes.length = 0;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('air-quality-api.open-meteo.com')) {
      return {
        ok: true,
        json: async () => ({
          hourly: {
            time: [berlinDate() + 'T12:00:00'],
            grass_pollen: [45], alder_pollen: [0], birch_pollen: [100],
            mugwort_pollen: [0], ragweed_pollen: [0], olive_pollen: [0],
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ last_update: '2026-08-17 11:00', content: [], measurements: [] }) };
  };
  await checkPollenHandler();
  globalThis.fetch = realFetch;
  const viennaPush = sentPushes.find((p) => p.payload.title.includes('Wien'));
  assert.ok(viennaPush, 'birch rise is delivered to the birch-only subscriber');
  assert.match(viennaPush.payload.body, /Birke/);
  assert.doesNotMatch(viennaPush.payload.body, /Gräser/);
  assert.match(viennaPush.payload.body, /Hohe Belastung/); // birch, not the unselected grass
});

test('subscribe: stores a normalized allergen selection', async () => {
  const payload = {
    subscription: subscription('allergens'),
    location: { lat: 48.14, lon: 11.58, country: 'DE', dwd: 121, lgl: 'DEMUNC' },
    locationName: 'München',
    allergens: ['grass', 'nope', 'birch', 'grass'],
  };
  const res = await subscribeHandler(jsonRequest(payload));
  assert.equal(res.status, 200);
  const store = fakeGetStore('push-subscriptions');
  const { blobs } = await store.list();
  let found = null;
  for (const { key } of blobs) {
    const row = await store.get(key);
    if (row?.subscription?.endpoint === payload.subscription.endpoint) found = row;
  }
  assert.deepEqual(found.allergens, ['birch', 'grass']);

  sentPushes.length = 0;
  const again = await subscribeHandler(jsonRequest({ ...payload, locationName: 'Schwabing', allergens: ['birch'] }));
  assert.equal(again.status, 200);
  assert.equal(sentPushes.length, 0, 'updating an existing subscription does not repeat the confirmation push');
  let updated = null;
  for (const { key } of (await store.list()).blobs) {
    const row = await store.get(key);
    if (row?.subscription?.endpoint === payload.subscription.endpoint) updated = row;
  }
  assert.equal(updated.locationName, 'Schwabing');
  assert.deepEqual(updated.allergens, ['birch']);
  assert.equal(updated.createdAt, found.createdAt);
});

test('history: GET rejects missing/invalid lat/lon', async () => {
  const res1 = await historyHandler(getRequest('http://localhost/x'));
  assert.equal(res1.status, 400);
  const res2 = await historyHandler(getRequest('http://localhost/x?lat=abc&lon=12'));
  assert.equal(res2.status, 400);
});

test('history: rejects non-GET', async () => {
  const res = await historyHandler(jsonRequest({}));
  assert.equal(res.status, 405);
});

test('history: reflects what check-pollen.mjs recorded across two runs — both entries present, both correctly attributed', async () => {
  // Fresh location so this doesn't collide with the München history the
  // earlier check-pollen tests already built up on the shared fake store.
  const lat = 48.4320, lon = 12.9386; // Pfarrkirchen
  const subsStore = fakeGetStore('push-subscriptions');
  await subsStore.setJSON('sub-history-test', {
    subscription: subscription('history-test'),
    location: { lat, lon, country: 'DE', dwd: 122, lgl: null },
    locationName: 'Pfarrkirchen',
  });

  const realFetch = globalThis.fetch;
  const fakeToday = berlinDate();
  globalThis.fetch = async (url) => {
    if (String(url).includes('opendata.dwd.de')) {
      return { ok: true, json: async () => ({ last_update: `${fakeToday} 11:00`, content: [] }) };
    }
    if (String(url).includes('air-quality-api.open-meteo.com')) {
      return {
        ok: true,
        json: async () => ({
          hourly: {
            time: [berlinDate() + 'T12:00:00'],
            grass_pollen: [7], alder_pollen: [0], birch_pollen: [0],
            mugwort_pollen: [0], ragweed_pollen: [0], olive_pollen: [0],
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ measurements: [] }) };
  };

  await checkPollenHandler(); // first run for this location -> baseline + first history entry
  globalThis.fetch = realFetch;

  const res = await historyHandler(getRequest(`http://localhost/x?lat=${lat}&lon=${lon}`));
  assert.equal(res.status, 200);
  const { history } = await res.json();
  assert.equal(history.length, 1);
  assert.equal(history[0].date, fakeToday);
  assert.equal(history[0].overall, 'low'); // grass=7 K/m³ -> low on the grass_pollen [10,50,200] thresholds
  assert.equal(history[0].pollens.grass.display, '7');
});

test('history: same-day re-runs update the existing entry in place instead of appending a duplicate', async () => {
  const lat = 48.4320, lon = 12.9386; // same Pfarrkirchen location as the previous test, same day
  const realFetch = globalThis.fetch;
  const fakeToday = berlinDate();
  globalThis.fetch = async (url) => {
    if (String(url).includes('opendata.dwd.de')) {
      return { ok: true, json: async () => ({ last_update: `${fakeToday} 11:00`, content: [] }) };
    }
    if (String(url).includes('air-quality-api.open-meteo.com')) {
      return {
        ok: true,
        json: async () => ({
          hourly: {
            time: [berlinDate() + 'T12:00:00'],
            grass_pollen: [60], alder_pollen: [0], birch_pollen: [0], // now high, same day
            mugwort_pollen: [0], ragweed_pollen: [0], olive_pollen: [0],
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ measurements: [] }) };
  };

  await checkPollenHandler();
  globalThis.fetch = realFetch;

  const res = await historyHandler(getRequest(`http://localhost/x?lat=${lat}&lon=${lon}`));
  const { history } = await res.json();
  assert.equal(history.length, 1, 'still one entry for the day, not two');
  assert.equal(history[0].pollens.grass.display, '60', 'updated in place to the latest value');
});

test('history: an unsubscribed/never-checked location returns an empty history, not an error', async () => {
  const res = await historyHandler(getRequest('http://localhost/x?lat=1.23&lon=4.56'));
  assert.equal(res.status, 200);
  const { history } = await res.json();
  assert.deepEqual(history, []);
});

test('API: rejects arbitrary endpoints, invalid keys, coordinates, cross-site and oversized requests', async () => {
  const valid = { subscription: subscription('security'), location: { lat: 48, lon: 12, country: 'DE', dwd: 121 } };
  for (const bad of [
    { ...valid, subscription: { ...valid.subscription, endpoint: 'https://fcm.googleapis.com.evil.example/push' } },
    { ...valid, subscription: { ...valid.subscription, endpoint: 'http://fcm.googleapis.com/push' } },
    { ...valid, subscription: { ...valid.subscription, endpoint: 'https://user@fcm.googleapis.com/push' } },
    { ...valid, subscription: { ...valid.subscription, keys: { ...keys, auth: 'invalid' } } },
    { ...valid, location: { lat: 91, lon: 12 } },
    { ...valid, location: { lat: 48, lon: -181 } },
    { ...valid, location: { lat: 48, lon: 12, country: 'DE', dwd: 999 } },
  ]) assert.equal((await subscribeHandler(jsonRequest(bad))).status, 400);
  const post = (body, headers) => new Request('http://localhost/x', { method: 'POST', body, headers });
  assert.equal((await subscribeHandler(post(JSON.stringify(valid), { 'Content-Type': 'text/plain' }))).status, 415);
  assert.equal((await subscribeHandler(post(JSON.stringify(valid), { 'Content-Type': 'application/json', Origin: 'https://evil.example' }))).status, 403);
  assert.equal((await subscribeHandler(post(JSON.stringify(valid) + ' '.repeat(9000), { 'Content-Type': 'application/json' }))).status, 413);
  for (const query of ['lat=48junk&lon=12', 'lat=91&lon=12', 'lat=48&lon=181', 'lat=48&lat=12&lon=12']) {
    assert.equal((await historyHandler(getRequest('http://localhost/x?' + query))).status, 400);
  }
});

test('API: ownership, concurrent inserts, idempotency and preview isolation', async () => {
  stores.clear();
  sentPushes.length = 0;
  const payload = { subscription: subscription('owner'), location: { lat: 48, lon: 12 } };
  const responses = await Promise.all([subscribeHandler(jsonRequest(payload)), subscribeHandler(jsonRequest(payload))]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  assert.equal(sentPushes.length, 1);
  const foreign = { ...payload.subscription, keys: { ...keys, auth: Buffer.alloc(16, 2).toString('base64url') } };
  assert.equal((await subscribeHandler(jsonRequest({ ...payload, subscription: foreign }))).status, 403);
  assert.equal((await unsubscribeHandler(jsonRequest({ subscription: foreign }))).status, 403);
  assert.equal((await unsubscribeHandler(jsonRequest({ endpoint: payload.subscription.endpoint }))).status, 400);
  const preview = { deploy: { context: 'deploy-preview' } };
  assert.equal((await subscribeHandler(jsonRequest(payload), preview)).status, 200);
  assert.equal((await unsubscribeHandler(jsonRequest(payload), preview)).status, 200);
  assert.equal((await fakeGetStore('push-subscriptions').list()).blobs.length, 1);
  assert.equal((await unsubscribeHandler(jsonRequest(payload))).status, 200);
  assert.equal((await unsubscribeHandler(jsonRequest(payload))).status, 200);
});

function pollenFetch(grass, date = berlinDate()) {
  return async (url) => {
    if (String(url).includes('air-quality-api.open-meteo.com')) return { ok: true, json: async () => ({
      hourly: { time: [date + 'T12:00:00'], grass_pollen: [grass] },
    }) };
    return { ok: false };
  };
}
async function runWithFetch(fetchMock) {
  const original = globalThis.fetch;
  globalThis.fetch = fetchMock;
  try { return await checkPollenHandler(); } finally { globalThis.fetch = original; }
}
async function seed(id = 'resilience') {
  await fakeGetStore('push-subscriptions').setJSON(id, {
    subscription: subscription(id), location: { lat: 47, lon: 15, country: 'AT' }, locationName: 'Test',
  });
}

test('scheduler: skips concurrent invocation and checkpoints before sending', async () => {
  stores.clear();
  await seed();
  await runWithFetch(pollenFetch(0));
  sentPushes.length = 0;
  let entered, resume;
  const enteredPromise = new Promise(resolve => { entered = resolve; });
  const resumed = new Promise(resolve => { resume = resolve; });
  const first = runWithFetch(async url => { entered(); await resumed; return pollenFetch(45)(url); });
  await enteredPromise;
  try {
    assert.equal((await (await checkPollenHandler()).json()).status, 'already-running');
    failSnapshotFinal = true;
  } finally { resume(); }
  await first;
  assert.equal(sentPushes.length, 1);
  assert.ok((await fakeGetStore('pollen-snapshots').get('47.00,15.00')).pending);
  await runWithFetch(pollenFetch(45));
  assert.equal(sentPushes.length, 1, 'no repeat after interrupted checkpoint finalization');
});

test('scheduler: missing or wrong-day data preserves baseline and history, expired subscriptions removed', async () => {
  stores.clear();
  await seed();
  await runWithFetch(pollenFetch(0));
  const snaps = fakeGetStore('pollen-snapshots');
  const before = await snaps.get('47.00,15.00');
  const history = await fakeGetStore('pollen-history').get('47.00,15.00');
  sentPushes.length = 0;
  await runWithFetch(pollenFetch(null));
  await runWithFetch(pollenFetch(200, '2000-01-01'));
  assert.deepEqual(await snaps.get('47.00,15.00'), before);
  assert.deepEqual(await fakeGetStore('pollen-history').get('47.00,15.00'), history);
  expiredEndpoints.add(endpoint('resilience'));
  await runWithFetch(pollenFetch(45));
  expiredEndpoints.clear();
  assert.equal((await fakeGetStore('push-subscriptions').list()).blobs.length, 0);
  assert.equal(sentPushes.length, 0);
});

test('scheduler: transient retries are bounded, unsafe legacy endpoint never sent', async () => {
  stores.clear();
  await seed();
  await fakeGetStore('push-subscriptions').setJSON('unsafe', {
    subscription: { ...subscription('unsafe'), endpoint: 'https://evil.example/push' },
    location: { lat: 47, lon: 15, country: 'AT' },
  });
  await runWithFetch(pollenFetch(0));
  failEndpoints.add(endpoint('resilience'));
  for (let i = 0; i < 4; i++) await runWithFetch(pollenFetch(45));
  failEndpoints.clear();
  sentPushes.length = 0;
  await runWithFetch(pollenFetch(45));
  assert.equal(sentPushes.length, 0);
  assert.equal((await fakeGetStore('pollen-snapshots').get('47.00,15.00')).pending, undefined);
});

test('quality: backend chooses fresh model fallback instead of stale ePIN/DWD; source change does not cause a push', async () => {
  stores.clear();
  sentPushes.length = 0;
  await fakeGetStore('push-subscriptions').setJSON('quality', {
    subscription: subscription('quality'), location: { lat: 48.1351, lon: 11.582, country: 'DE', dwd: 121 },
    locationName: 'München',
  });
  const reply = (grass, useDwd) => async (url) => {
    const u = String(url);
    if (u.includes('air-quality-api.open-meteo.com')) return { ok: true, json: async () => ({
      hourly: { time: [berlinDate() + 'T12:00:00'], grass_pollen: [grass] },
    }) };
    if (u.includes('opendata.dwd.de')) return { ok: true, json: async () => ({
      last_update: useDwd ? berlinDate() + ' 00:00' : '2000-01-01 11:00',
      content: [{ partregion_id: 121, Pollen: { Graeser: { today: '3' } } }],
    }) };
    return { ok: true, json: async () => ({ measurements: [
      { location: 'DEMUNC', polle: 'Poaceae', data: [{ value: 5000, to: 1 }] },
    ] }) };
  };
  await runWithFetch(reply(5, false));
  const historyStore = fakeGetStore('pollen-history');
  const first = (await historyStore.get('48.14,11.58')).at(-1);
  assert.equal(first.pollens.grass.source, 'om');
  assert.equal(first.pollens.grass.kind, 'forecast');
  assert.deepEqual(first.coverage, { available: 1, total: 10 });
  await runWithFetch(reply(5, true));
  const latest = (await historyStore.get('48.14,11.58')).at(-1);
  assert.equal(latest.pollens.grass.source, 'dwd');
  assert.equal(sentPushes.length, 0, 'a source switch is not an increase from the same source');
});

test('reference history: bounded schedule covers all 17 fixed cities without push subscriptions or VAPID', async () => {
  stores.clear();
  sentPushes.length = 0;
  const { default: collect, citiesForRun, config } = await import('../netlify/functions/collect-history.mjs');
  const batches = [0, 2, 4].map(hour => citiesForRun(new Date(Date.UTC(2026, 8, 28, hour))));
  assert.equal(new Set(batches.flat().map(loc => loc.name)).size, 17);
  assert.ok(batches.every(batch => batch.length <= 6));
  assert.equal(config.schedule, '15 */2 * * *');
  const original = globalThis.fetch;
  const prev = process.env.VAPID_PRIVATE_KEY;
  delete process.env.VAPID_PRIVATE_KEY;
  let requests = 0;
  globalThis.fetch = async url => { requests++; return pollenFetch(45)(url); };
  try {
    const expected = citiesForRun();
    const res = await collect(undefined, { deploy: { context: 'production' } });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).saved, expected.length);
    assert.ok(requests <= expected.length + 2, 'shared DWD/ePIN per batch');
    assert.equal((await fakeGetStore('push-subscriptions').list()).blobs.length, 0);
    assert.equal(sentPushes.length, 0);
    for (const loc of expected) {
      const res = await historyHandler(getRequest(`http://localhost/x?lat=${loc.lat}&lon=${loc.lon}`));
      assert.equal((await res.json()).history[0].pollens.grass.level, 'medium');
    }
    const before = requests;
    assert.equal((await (await collect(undefined, { deploy: { context: 'deploy-preview' } })).json()).status, 'preview-skipped');
    assert.equal(requests, before);
  } finally { globalThis.fetch = original; process.env.VAPID_PRIVATE_KEY = prev; }
});

test('reference history: one failing city does not discard other city samples', async () => {
  stores.clear();
  const { default: collect, citiesForRun } = await import('../netlify/functions/collect-history.mjs');
  const original = globalThis.fetch;
  const cities = citiesForRun();
  const failed = cities[0];
  globalThis.fetch = async url => {
    if (String(url).includes('air-quality-api') && Number(new URL(url).searchParams.get('latitude')) === failed.lat) return { ok: false };
    return pollenFetch(45)(url);
  };
  try {
    const res = await collect();
    assert.deepEqual(await res.json(), { scheduled: cities.length, saved: cities.length - 1, failed: 1 });
  } finally { globalThis.fetch = original; }
});

test('history: concurrent writes keep newest sample and a separate day, old rows out of calendar window', async () => {
  stores.clear();
  const { recordHistory } = await import('../netlify/lib/history-store.mjs');
  const { default: PollenLogic } = await import('../pollen-logic.js');
  const today = PollenLogic.addDays(berlinDate(), -1), yesterday = PollenLogic.addDays(today, -1), old = PollenLogic.addDays(today, -90);
  const sample = (date, value, hour) => {
    const referenceDate = new Date(date + 'T' + hour + ':00:00Z');
    const { days } = PollenLogic.prepareForecast({ rawOM: { hourly: { time: [date + 'T12:00'], grass_pollen: [value] } }, referenceDate });
    return { dateStr: date, pollens: days[0].pollens, recordedAt: referenceDate.toISOString() };
  };
  const store = fakeGetStore('pollen-history');
  const key = '48.14,11.58';
  await store.setJSON(key, [{ date: old, ...sample(old, 80, '10') }]);
  await Promise.all([recordHistory(store, key, sample(today, 80, '10')),
    recordHistory(store, key, sample(today, 5, '09')), recordHistory(store, key, sample(yesterday, 7, '10'))]);
  const { history } = await (await historyHandler(getRequest('http://localhost/x?lat=48.14&lon=11.58'))).json();
  assert.deepEqual(history.map(row => row.date), [yesterday, today]);
  assert.equal(history[1].pollens.grass.display, '80');
});

test('scheduler: temporary history storage failure does not block valid push changes', async () => {
  stores.clear();
  sentPushes.length = 0;
  await seed('history-isolated');
  await runWithFetch(pollenFetch(0));
  failHistoryWrite = true;
  try {
    await runWithFetch(pollenFetch(45));
    assert.equal(sentPushes.length, 1);
    assert.equal(sentPushes[0].subscription.endpoint, endpoint('history-isolated'));
  } finally { failHistoryWrite = false; }
});

test('ops: public endpoint initializes, refuses writes, isolates previews and redacts private metrics', async () => {
  stores.clear();
  const { default: health } = await import('../netlify/functions/health.mjs');
  const req = () => getRequest('http://localhost/health');
  assert.equal((await health(req())).status, 503);
  assert.equal((await health(jsonRequest({}))).status, 405);
  const startedAt = Date.now() - 1000;
  const store = fakeGetStore('pollen-ops');
  await store.setJSON('check-pollen', { startedAt, completedAt: Date.now(), state: 'healthy',
    id: 'secret-id', metrics: { pushAccepted: 42, location: 'privatelocation' }, sources: { 'om:unavailable': 4 } });
  await store.setJSON('collect-history', { startedAt, completedAt: Date.now(), state: 'healthy',
    sources: { 'om:no-current-data': 5, 'dwd:available': 3 } });
  const result = await health(req());
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  const body = await result.text();
  assert.doesNotMatch(body, /secret-id|pushAccepted|privatelocation|metrics/);
  assert.equal(JSON.parse(body).sources.om, 'no-current-data');
  assert.equal(JSON.parse(body).sources.lgl, 'not-checked');
  assert.equal((await health(req(), { deploy: { context: 'deploy-preview' } })).status, 503);
  await store.setJSON('check-pollen', { startedAt: Date.now() - 196 * 60_000, state: 'healthy' });
  assert.equal((await (await health(req())).json()).jobs['check-pollen'].status, 'stale');
  await store.setJSON('check-pollen', { startedAt: Date.now() - 181_000, state: 'running' });
  assert.equal((await (await health(req())).json()).jobs['check-pollen'].status, 'stale');
});

test('ops: idle push, accepted push, retryable push and expiry are distinguished', async () => {
  stores.clear();
  await checkPollenHandler();
  const ops = fakeGetStore('pollen-ops');
  assert.equal((await ops.get('check-pollen')).state, 'healthy');
  await seed('accepted');
  await seed('retry');
  await seed('expired');
  await runWithFetch(pollenFetch(0));
  failEndpoints.add(endpoint('retry'));
  expiredEndpoints.add(endpoint('expired'));
  try {
    await runWithFetch(pollenFetch(45));
    const { state, metrics } = await ops.get('check-pollen');
    assert.equal(state, 'degraded');
    assert.equal(metrics.pushAttempted, 3);
    assert.equal(metrics.pushAccepted, 1);
    assert.equal(metrics.pushExpired, 1);
    assert.equal(metrics.pushRetryable, 1);
  } finally { failEndpoints.clear(); expiredEndpoints.clear(); }
});

test('ops: empty current source data is not a transport outage', async () => {
  stores.clear();
  await seed();
  await runWithFetch(async () => ({ ok: true, json: async () => ({ hourly: { time: [], grass_pollen: [] } }) }));
  let heartbeat = await fakeGetStore('pollen-ops').get('check-pollen');
  assert.equal(heartbeat.state, 'healthy');
  assert.equal(heartbeat.metrics.noCurrentData, 1);
  await runWithFetch(async () => ({ ok: false }));
  heartbeat = await fakeGetStore('pollen-ops').get('check-pollen');
  assert.equal(heartbeat.state, 'failed');
  assert.equal(heartbeat.metrics.failed, 1);
});

test('ops: older heartbeat cannot replace newer invocation', async () => {
  stores.clear();
  const { finishOps } = await import('../netlify/lib/ops.mjs');
  const store = fakeGetStore('pollen-ops');
  const recent = { id: 'newer', startedAt: Date.now(), state: 'running' };
  await store.setJSON('collect-history', recent);
  await finishOps(undefined, 'collect-history', { id: 'older', startedAt: recent.startedAt - 10 }, 'healthy', {}, {});
  assert.deepEqual(await store.get('collect-history'), recent);
});

test('health monitor rejects incomplete payloads and HTTP errors', async () => {
  const { evaluateHealth } = await import('../scripts/check-health.mjs');
  const job = { status: 'healthy', startedAt: new Date().toISOString() };
  const payload = { version: 1, status: 'healthy', jobs: { 'check-pollen': job, 'collect-history': job } };
  assert.equal(evaluateHealth(200, payload), true);
  assert.equal(evaluateHealth(503, payload), false);
  assert.equal(evaluateHealth(200, { ...payload, jobs: {} }), false);
  assert.equal(evaluateHealth(200, { ...payload, status: 'attention' }), false);
});
