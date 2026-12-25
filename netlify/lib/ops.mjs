import { randomUUID } from 'node:crypto';
import { storeFor } from './api.mjs';

export const JOBS = ['check-pollen', 'collect-history'];
const MAX_AGE = 195 * 60_000;
const MAX_RUNNING = 3 * 60_000;
const SOURCES = ['dwd', 'lgl', 'om'];
const STATES = ['available', 'unavailable', 'no-current-data'];

export function countSources(counts, states = {}) {
  for (const source of SOURCES) {
    const status = states[source];
    if (!STATES.includes(status)) continue;
    const k = source + ':' + status;
    counts[k] = (counts[k] ?? 0) + 1;
  }
}
export function summarizeSources(counts = {}) {
  return Object.fromEntries(SOURCES.map(source => {
    const [available, unavailable, empty] = STATES.map(s => counts[source + ':' + s] ?? 0);
    return [source, available ? (unavailable || empty ? 'mixed' : 'available')
      : unavailable ? (empty ? 'mixed' : 'unavailable')
      : empty ? 'no-current-data' : 'not-checked'];
  }));
}
export function sourceOutage(counts) {
  return Object.values(summarizeSources(counts)).includes('unavailable');
}

// One bounded record per job. Monitoring must never prevent actual job work.
export async function beginOps(context, job) {
  const run = { id: randomUUID(), startedAt: Date.now(), state: 'running' };
  try {
    const store = storeFor('pollen-ops', context);
    const previous = await store.getWithMetadata(job, { type: 'json' });
    if (previous?.data.startedAt > run.startedAt) return run;
    await store.setJSON(job, run, previous ? { onlyIfMatch: previous.etag } : { onlyIfNew: true });
  } catch { console.warn('ops heartbeat start failed', job); }
  return run;
}

export async function finishOps(context, job, run, state, metrics, sources) {
  const record = { ...run, state, completedAt: Date.now(), metrics, sources };
  console.info('ops completion', job, { state, metrics, sources });
  try {
    const store = storeFor('pollen-ops', context);
    const previous = await store.getWithMetadata(job, { type: 'json' });
    if (previous && previous.data.id !== run.id && previous.data.startedAt >= run.startedAt) return;
    await store.setJSON(job, record, previous ? { onlyIfMatch: previous.etag } : { onlyIfNew: true });
  } catch { console.warn('ops heartbeat finish failed', job); }
}

function timestamp(ms) {
  return Number.isFinite(ms) && ms > 0 && ms <= 8.64e15 ? new Date(ms).toISOString() : null;
}
export function publicJob(record, now = Date.now()) {
  if (!record || !Number.isFinite(record.startedAt) || record.startedAt > now) return { status: 'initializing', startedAt: null, completedAt: null };
  let status = ['running', 'healthy', 'degraded', 'failed'].includes(record.state) ? record.state : 'failed';
  if (now - record.startedAt > (status === 'running' ? MAX_RUNNING : MAX_AGE)) status = 'stale';
  return { status, startedAt: timestamp(record.startedAt), completedAt: timestamp(record.completedAt) };
}

export function publicHealth(records, now = Date.now()) {
  const jobs = Object.fromEntries(JOBS.map(job => [job, publicJob(records[job], now)]));
  const healthy = Object.values(jobs).every(job => ['healthy', 'running'].includes(job.status));
  // Only fixed reference-city source summaries, never subscriber-derived data.
  const collector = records['collect-history'];
  const sources = ['healthy', 'degraded', 'failed'].includes(jobs['collect-history'].status)
    ? summarizeSources(collector?.sources) : summarizeSources();
  return { version: 1, status: healthy ? 'healthy' : 'attention', jobs, sources };
}
