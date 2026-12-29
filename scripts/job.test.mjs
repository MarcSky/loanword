import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DATA = mkdtempSync(join(tmpdir(), 'loanword-job-'));
process.env.CLAUDE_PLUGIN_DATA = DATA;

const { batchJob, chunk, heldBy, progressIn, running } = await import('./job.mjs');
const { writeJson } = await import('./store.mjs');

test.after(() => rmSync(DATA, { recursive: true, force: true }));

test('the queue is split into batches, with the remainder kept', () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunk([], 2), []);
  assert.equal(chunk(Array.from({ length: 339 }, (_, i) => i), 20).length, 17);
  assert.equal(
    chunk(Array.from({ length: 339 }, (_, i) => i), 20).flat().length,
    339,
    'no record is dropped between batches',
  );
});

test('a lock is held by a living process, whatever wrote it', () => {
  const plain = join(DATA, 'plain.lock');
  const structured = join(DATA, 'structured.lock');
  const progress = join(DATA, 'held.progress');

  writeFileSync(plain, String(process.pid));
  assert.equal(heldBy(plain), true, 'a build writes its pid as text');

  writeJson(structured, { pid: process.pid });
  assert.equal(heldBy(structured), true, 'the filing pass writes it as JSON');

  writeJson(progress, { total: 5, done: 1 });
  writeFileSync(structured, JSON.stringify({ pid: 999999 }));
  assert.equal(heldBy(structured, progress), false, 'a dead pid releases the lock');
  assert.equal(progressIn(progress), null, 'and takes its progress with it');
  assert.equal(progressIn(join(DATA, 'nothing.json')), null);

  rmSync(plain, { force: true });
  assert.equal(heldBy(plain), false, 'no lock, no build');
});

test('a process that is gone, or was never one, holds nothing', () => {
  assert.equal(running(process.pid), true);
  assert.equal(running(999999), false);
  assert.equal(running(0), false);
  assert.equal(running(NaN), false);
});

const job = (name, size) => {
  const lock = join(DATA, `${name}.lock`);
  const progress = join(DATA, `${name}.progress`);
  return { lock, progress, ...batchJob({ lock, progress, size }) };
};

test('a job works through its batches, says how far it is, and leaves nothing behind', async () => {
  const run = job('whole', 2);
  const seen = [];
  const steps = [];
  const result = await run.run(
    ['a', 'b', 'c'],
    async (batch) => {
      assert.equal(run.busy(), true, 'the lock is held while a batch is out');
      steps.push(run.readProgress().done);
      seen.push(batch);
      return batch.length;
    },
    (done, batch) => steps.push(`${batch}:${done}`),
  );
  assert.deepEqual(seen, [['a', 'b'], ['c']]);
  assert.deepEqual(result, { changed: 3, batches: 2 });
  assert.deepEqual(steps, ['1:0', 0, '1:2', '2:2', 2, '2:3']);
  assert.equal(run.busy(), false);
  assert.equal(run.readProgress(), null);
});

test('a batch that throws still releases the lock', async () => {
  const run = job('broken', 1);
  await assert.rejects(run.run(['a'], async () => { throw new Error('no answer'); }), /no answer/);
  assert.equal(existsSync(run.lock), false);
  assert.equal(existsSync(run.progress), false);
});
