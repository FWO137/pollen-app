// Loads the real sw.js in a minimal fake ServiceWorkerGlobalScope and
// exercises its push/notificationclick handlers — Playwright (used for the
// browser-integration tests in tests/e2e/) has no API to dispatch a
// synthetic 'push' event into a real service worker registration, so this
// verifies that logic directly instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const SW_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'sw.js');

function loadSw(overrides = {}) {
  const listeners = {};
  const shownNotifications = [];
  const sandbox = {
    self: {
      addEventListener: (type, fn) => { listeners[type] = fn; },
      registration: {
        showNotification: async (title, opts) => { shownNotifications.push({ title, opts }); },
      },
      clients: { matchAll: async () => [], openWindow: async (url) => ({ opened: url }) },
      location: { origin: 'https://pollen-check.netlify.app' },
      skipWaiting: async () => {},
    },
    caches: {
      open: async () => ({ addAll: async () => {}, put: async () => {}, match: async () => undefined }),
      keys: async () => [],
      match: async () => undefined,
    },
    console,
    URL,
    Response,
    ...overrides,
  };
  sandbox.self.self = sandbox.self;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(SW_PATH, 'utf8'), sandbox);
  return { listeners, shownNotifications };
}

async function firePush(listeners, data) {
  let waited = null;
  listeners.push({ data: { json: () => data }, waitUntil: (p) => { waited = p; } });
  await waited;
}

test('sw.js push handler: shows the server-sent title/body with a collapsing tag', async () => {
  const { listeners, shownNotifications } = loadSw();
  await firePush(listeners, {
    title: 'Pollenwerte aktualisiert – Pfarrkirchen',
    body: 'Geringe Belastung — Gräser: 9 K/m³',
  });

  assert.equal(shownNotifications.length, 1);
  assert.equal(shownNotifications[0].title, 'Pollenwerte aktualisiert – Pfarrkirchen');
  assert.match(shownNotifications[0].opts.body, /9 K\/m³/);
  // Same tag across pushes -> a newer update replaces an unread older one instead of stacking.
  assert.equal(shownNotifications[0].opts.tag, 'pollen-update');
});

test('sw.js push handler: a malformed (non-JSON) payload falls back to default text instead of throwing', async () => {
  const { listeners, shownNotifications } = loadSw();
  let waited = null;
  listeners.push({
    data: { json: () => { throw new Error('not json'); } },
    waitUntil: (p) => { waited = p; },
  });
  await waited;

  assert.equal(shownNotifications.length, 1);
  assert.equal(shownNotifications[0].title, 'Pollenflug');
});

test('sw.js push handler: no data at all still shows a default notification', async () => {
  const { listeners, shownNotifications } = loadSw();
  let waited = null;
  listeners.push({ data: null, waitUntil: (p) => { waited = p; } });
  await waited;

  assert.equal(shownNotifications.length, 1);
  assert.equal(shownNotifications[0].title, 'Pollenflug');
});

test('sw.js install precaches every frontend module, CSS file and local hero image', async () => {
  let precached = [];
  const { listeners } = loadSw({ caches: { open: async () => ({ addAll: async paths => { precached = [...paths]; } }) } });
  let wait;
  listeners.install({ waitUntil: p => { wait = p; } });
  await wait;
  const root = path.dirname(SW_PATH);
  const files = fs.readdirSync(path.join(root, 'app'), { recursive: true })
    .filter(name => /\.(mjs|js|css)$/.test(name)).map(name => '/app/' + name);
  for (const file of files) assert.ok(precached.includes(file), 'missing shell module ' + file);
  assert.ok(precached.includes('/pollen-logic.js'));
  assert.ok(precached.includes('/index.html'));
  for (const asset of [
    '/assets/botanical/hero-spring.webp',
    '/assets/botanical/hero-spring-dark.webp',
    '/assets/botanical/hero-winter.webp',
    '/assets/botanical/hero-winter-dark.webp',
    '/assets/botanical/rain-leaf.webp',
    '/assets/botanical/rain-leaf-dark.webp',
    '/assets/botanical/icon-birke.webp',
    '/assets/botanical/icon-graeser.webp',
    '/assets/botanical/icon-hasel.webp',
    '/assets/botanical/icon-erle.webp',
    '/assets/botanical/icon-beifuss.webp',
    '/assets/botanical/icon-ambrosia.webp',
    '/assets/fonts/PlusJakartaSans-Variable.woff2',
  ]) {
    assert.ok(precached.includes(asset), 'missing shell asset ' + asset);
    assert.ok(fs.existsSync(path.join(root, asset.slice(1))), 'missing file ' + asset);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
  for (const icon of manifest.icons) assert.ok(precached.includes(icon.src), 'missing manifest icon ' + icon.src);
  assert.equal(precached.some(p => p.includes('/.netlify/functions/')), false, 'API responses must not be cached');
});

test('sw.js fetch does not replace a good shell asset with an HTTP error', async () => {
  let puts = 0;
  const fallback = new Response('cached shell module');
  const { listeners } = loadSw({
    fetch: async () => new Response('temporary error', { status: 503 }),
    caches: { match: async () => fallback, open: async () => ({ put: async () => { puts++; } }) },
  });
  let handled;
  listeners.fetch({ request: { method: 'GET', url: 'https://pollen-check.netlify.app/app/main.mjs' },
    respondWith: p => { handled = p; } });
  assert.equal(await (await handled).text(), 'cached shell module');
  assert.equal(puts, 0);
  handled = null;
  listeners.fetch({ request: { method: 'GET', url: 'https://pollen-check.netlify.app/.netlify/functions/history?lat=48&lon=12' },
    respondWith: p => { handled = p; } });
  assert.equal(handled, null, 'API stays network-only');
});
