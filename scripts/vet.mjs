import * as db from './db.mjs';
import { askFull, brief, cardsFrom, effortFor, modelFor, repairPrompt, triage } from './build.mjs';
import { batchJob } from './job.mjs';
import { broken, reasonsOf, vet as vetCard } from './lexis.mjs';
import { config, frequentWords, log, paths, writeSnapshots } from './store.mjs';
import { stemKey } from './stem.mjs';

const BATCH_CARDS = 20;
const SAMPLE_SIZE = 20;

const job = batchJob({ lock: paths.vetLock, progress: paths.vetProgress, size: BATCH_CARDS });

export const { busy, readProgress } = job;

function brokenOnes(cards, pair, stopWords = new Set()) {
  const items = [];
  for (const card of cards) {
    const issues = vetCard(card, pair, { stopWords, record: null });
    if (broken(issues)) items.push({ card: { ...card, n: card.id }, reasons: reasonsOf(issues), record: null });
  }
  return items;
}

export function repeatsOf(cards, lang = '') {
  const seen = new Set();
  const repeats = [];
  for (const card of cards) {
    if (!card.concept || card.type === 'letter') continue;
    const front = stemKey(card.front, lang);
    if (!front) continue;
    const key = `${card.concept} ${front}`;
    if (seen.has(key)) repeats.push(card);
    else seen.add(key);
  }
  return repeats;
}

function summaryOf(items, total, repeats = 0) {
  const byReason = {};
  for (const { reasons } of items) for (const reason of reasons) byReason[reason] = (byReason[reason] || 0) + 1;
  const samples = items.slice(0, SAMPLE_SIZE).map(({ card, reasons }) => ({ id: card.id, front: card.front, back: card.back, reasons }));
  return { total, broken: items.length, byReason, samples, repeats, repaired: 0, dropped: 0 };
}

export const report = (cards, pair, stopWords = new Set()) =>
  summaryOf(brokenOnes(cards, pair, stopWords), cards.length, repeatsOf(cards, pair.target).length);

export async function repair({ apply = false, onProgress = () => {} } = {}) {
  const cfg = config();
  const pair = { native: cfg.native, target: cfg.target };
  const deck = db.deckIdIfAny(cfg.native, cfg.target);
  const cards = deck === null ? [] : db.cardsOfDeck(deck);
  const stopWords = frequentWords(cfg.target);
  const repeats = repeatsOf(cards, pair.target);
  const gone = new Set(repeats.map((card) => card.id));
  const items = brokenOnes(cards.filter((card) => !gone.has(card.id)), pair, stopWords);
  const summary = summaryOf(items, cards.length, repeats.length);
  if (!apply) return summary;
  if (busy()) return { ...summary, skipped: 'a vet is already running' };

  const dropped = repeats.length;
  if (dropped) {
    db.tx(() => {
      for (const card of repeats) db.junkCard(card.id, deck, 'duplicate', card.front);
    });
    log(`vet dropped ${dropped} repeat(s)`);
    writeSnapshots(cfg.native, cfg.target, { force: true });
  }
  if (!items.length) return { ...summary, dropped };

  const model = modelFor(cfg);
  const system = brief();
  const effort = effortFor('vet');
  const { changed: repaired } = await job.run(
    items,
    async (batch) => {
      const answer = await askFull(repairPrompt(batch, pair), () => {}, { model, system, effort });
      const raw = cardsFrom(answer, { kind: 'vet', model, effort, target: cfg.target, records: batch.length });
      const wanted = new Set(batch.map((item) => item.card.id));
      const fixed = triage(raw, [], pair, stopWords).kept.filter((card) => wanted.has(card.n));
      db.tx(() => {
        for (const { n, front, back, example, keywords } of fixed) {
          db.rewriteCard(n, { front, back, example, keywords: Array.isArray(keywords) ? keywords : [] });
        }
      });
      return fixed.length;
    },
    onProgress,
  );
  if (repaired) writeSnapshots(cfg.native, cfg.target, { force: true });
  log(
    `vet ${JSON.stringify({
      deck: `${cfg.native}>${cfg.target}`,
      total: cards.length,
      broken: summary.broken,
      repeats: repeats.length,
      repaired,
    })}`,
  );
  return { ...summary, repaired, dropped };
}
