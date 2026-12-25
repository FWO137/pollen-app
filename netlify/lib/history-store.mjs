import PollenLogic from '../../pollen-logic.js';

const { makeHistoryEntry, mergePollenHistory, berlinDateStr } = PollenLogic;

// Both the existing push job and the independent reference-city job use
// this helper. Optimistic concurrency prevents simultaneous writes from
// losing a different day or overwriting a newer same-day capture.
export async function recordHistory(store, sig, { dateStr, pollens, recordedAt }) {
  const reference = new Date(recordedAt);
  const entry = makeHistoryEntry(dateStr, pollens, reference);
  if (!entry) return false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await store.getWithMetadata(sig, { type: 'json' });
    const history = mergePollenHistory([current?.data, [entry]], berlinDateStr());
    const result = await store.setJSON(sig, history, current
      ? { onlyIfMatch: current.etag } : { onlyIfNew: true });
    if (result.modified) return true;
  }
  throw new Error('Concurrent history write');
}

export async function readHistory(store, sig) {
  const history = await store.get(sig, { type: 'json' });
  return mergePollenHistory([history]);
}
