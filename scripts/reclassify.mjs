#!/usr/bin/env node

import { isMain } from './cli.mjs';
import * as db from './db.mjs';
import { askFull, cardsFrom, effortFor, runDetached, topicLines } from './build.mjs';
import { ALL_CATEGORIES } from './categories.mjs';
import { batchJob } from './job.mjs';
import { config, enabledCategories, log, normalizeTopic, paths } from './store.mjs';

export const BATCH_CARDS = 60;
const FILING_MODEL = 'haiku';

const job = batchJob({ lock: paths.filingLock, progress: paths.filingProgress, size: BATCH_CARDS });

export const { busy, readProgress } = job;

export function promptFor(cards, cfg, topics = []) {
  const allowed = enabledCategories(cfg);
  return [
    `You are filing vocabulary cards for a learner who writes ${cfg.native} and is learning ${cfg.target}.`,
    `Give each card the one category it belongs under, from exactly this list: ${allowed.join(', ')}.`,
    'Use the keys as written. Never invent a key, translate one, or return one that is not on the list.',
    '`phrasing` is for set phrases and idioms whose meaning is not the sum of their words.',
    '`connectors` is for discourse glue. `everyday` is the fallback when nothing else fits — prefer it to forcing a fit.',
    '',
    `Also give each card a topic: the situation the item belongs to, one or two words in ${cfg.native}, lower-case, no punctuation, at most 24 characters — like code review, airport, renting a flat, standup. Reuse a label already in use under the same category when one fits; coin a new one only when none does. Leave it "" only when no situation fits at all.`,
    ...topicLines(topics),
    '',
    'Reply with STRICTLY a minified JSON array and nothing else, one object per card:',
    '[{"id":"the id you were given","category":"one key from the list","topic":"one or two words"}]',
    '',
    'The cards follow, one JSON object per line:',
    '',
    ...cards.map((card) =>
      JSON.stringify({
        id: card.id,
        front: card.front,
        back: card.back,
        example: card.example || '',
        category: card.category || '',
        topic: card.topic || '',
      }),
    ),
  ].join('\n');
}

export function acceptedFilings(rows, cards, allowed) {
  const known = new Map(cards.map((card) => [card.id, card]));
  const offered = new Set(allowed);
  const out = [];
  const seen = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = typeof row?.id === 'string' ? row.id : '';
    const category = typeof row?.category === 'string' ? row.category.toLowerCase().trim() : '';
    if (!known.has(id) || seen.has(id)) continue;
    if (!offered.has(category) || !ALL_CATEGORIES.includes(category)) continue;
    seen.add(id);
    const card = known.get(id);
    const topic = row.topic === undefined ? card.topic || '' : normalizeTopic(row.topic);
    if (card.category !== category || (card.topic || '') !== topic) out.push({ id, category, topic });
  }
  return out;
}

export async function reclassify({ onProgress = () => {} } = {}) {
  const cfg = config();
  const deck = db.deckIdIfAny(cfg.native, cfg.target);
  if (deck === null) return { moved: 0, total: 0, batches: 0 };
  const cards = db.cardsOfDeck(deck);
  if (!cards.length) return { moved: 0, total: 0, batches: 0 };
  if (busy()) return { moved: 0, total: cards.length, batches: 0, skipped: 'a rebuild is already running' };

  const allowed = enabledCategories(cfg);
  const effort = effortFor('filer');
  const { changed: moved, batches } = await job.run(
    cards,
    async (batch) => {
      const prompt = promptFor(batch, cfg, db.topicsOf(deck));
      const answer = await askFull(prompt, () => {}, { model: FILING_MODEL, effort });
      const rows = cardsFrom(answer, {
        kind: 'filer',
        model: FILING_MODEL,
        effort,
        target: cfg.target,
        records: batch.length,
      });
      const filings = acceptedFilings(rows, batch, allowed);
      db.tx(() => {
        for (const { id, ...filing } of filings) db.setFiling(id, filing);
      });
      return filings.length;
    },
    onProgress,
  );
  log(`categories rebuilt ${JSON.stringify({ deck: `${cfg.native}>${cfg.target}`, cards: cards.length, moved })}`);
  return { moved, total: cards.length, batches };
}

export function rebuildInBackground() {
  return busy() ? false : runDetached(import.meta.url);
}

if (isMain(import.meta.url)) {
  const { ensureMigrated } = await import('./migrate.mjs');
  ensureMigrated();
  try {
    const out = await reclassify({
      onProgress: (done, batch) => console.log(`Filing card ${done} of the deck, batch ${batch}…`),
    });
    console.log(`${out.moved} card(s) moved to another category or topic.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
  db.close();
}
