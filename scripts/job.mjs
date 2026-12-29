import { readFileSync, rmSync, statSync } from 'node:fs';
import { readJson, writeJson } from './store.mjs';

const STALE_LOCK_MS = 30 * 60_000;

export const chunk = (rows, size) =>
  Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, i * size + size));

const pidIn = (file) => {
  const raw = readFileSync(file, 'utf8').trim();
  const parsed = raw.startsWith('{') ? readJson(file, {})?.pid : raw;
  return Number(parsed);
};

export const running = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

export function heldBy(lock, progress = '') {
  try {
    const fresh = Date.now() - statSync(lock).mtimeMs < STALE_LOCK_MS;
    if (fresh && running(pidIn(lock))) return true;
  } catch {
    return false;
  }
  rmSync(lock, { force: true });
  if (progress) rmSync(progress, { force: true });
  return false;
}

export const progressIn = (file) => {
  const seen = readJson(file, null);
  return seen && typeof seen.total === 'number' ? seen : null;
};

export function batchJob({ lock, progress, size }) {
  return {
    busy: () => heldBy(lock, progress),
    readProgress: () => progressIn(progress),
    async run(items, work, onProgress = () => {}) {
      writeJson(lock, { pid: process.pid });
      const startedAt = new Date().toISOString();
      const batches = chunk(items, size);
      const report = (done, batch) => {
        writeJson(progress, { total: items.length, done, batch, batches: batches.length, startedAt });
        onProgress(done, batch);
      };
      try {
        let changed = 0;
        for (const [index, batch] of batches.entries()) {
          report(index * size, index + 1);
          changed += await work(batch);
          report(index * size + batch.length, index + 1);
        }
        return { changed, batches: batches.length };
      } finally {
        rmSync(lock, { force: true });
        rmSync(progress, { force: true });
      }
    },
  };
}
