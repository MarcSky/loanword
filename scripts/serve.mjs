#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join, normalize, resolve, sep } from 'node:path';
import { createEmptyCard, fsrs, generatorParameters, Rating } from 'ts-fsrs';
import * as analytics from './analytics.mjs';
import * as level from './level.mjs';
import { alphabetRecord, offerAlphabet } from './alphabet.mjs';
import {
  askFull,
  build,
  buildBeforeServing,
  buildInBackground,
  dropQueued,
  effortFor,
  modelFor,
  queuePreview,
  queueSizes,
} from './build.mjs';
import { flag } from './cli.mjs';
import * as filing from './reclassify.mjs';
import { conceptsInto, copiedInto, planClone, selectForClone, sourcePair, suggestStarter } from './clone.mjs';
import * as db from './db.mjs';
import { toCsv, writeCsv } from './export-anki.mjs';
import { languages as dictionaries } from './i18n.mjs';
import { keepIpa } from './lexis.mjs';
import { isRtl } from './languages.mjs';
import { MAX_CHARS, MAX_IDS, RANGES, SESSION_LENGTHS, textIn } from './limits.mjs';
import { ensureMigrated, migrate } from './migrate.mjs';
import { readFeedback, writingBrief } from './orthography.mjs';
import { candidates as peekCandidates, pickPeek, renderPeek } from './peek.mjs';
import { clozeOf, planSession } from './session.mjs';
import * as speech from './speech.mjs';
import { tidy } from './tidy.mjs';
import { repair } from './vet.mjs';
import {
  CATEGORIES,
  enabledCategories,
  CEFR_LEVELS,
  DATA,
  PLUGIN_ROOT,
  activeTargets,
  adoptQueue,
  appendJsonl,
  bucketStats,
  cardWords,
  config,
  decksOnDisk,
  forgetTarget,
  isLearned,
  knownWords,
  loadCards,
  log,
  masteryOf,
  normalizeCategory,
  normalizeCefr,
  normalizeTopic,
  paths,
  frequentWords,
  peekFile,
  publicConfig,
  queueFile,
  readJson,
  readJsonl,
  recordUsage,
  sameWord,
  saveKnownWords,
  SamePairError,
  saveSettings,
  tildify,
  usageTotals,
  usageWindows,
  wildFile,
  writeSnapshots,
} from './store.mjs';

const PORT = Number(process.env.LOANWORD_PORT) || 4747;
const MAX_BODY_BYTES = 64 * 1024;
const ACTIVITY_DAYS = 84;

const scheduler = fsrs(generatorParameters({ enable_fuzz: true }));
const GRADES = [1, 2, 3, 4];

if (!db.sqliteAvailable()) {
  console.error(
    'Loanword needs Node 22.16 or newer — this build has no node:sqlite.\n' +
      'Update Node (nodejs.org, `brew upgrade node`, or `nvm install --lts`) and try again.',
  );
  process.exit(1);
}

ensureMigrated();
rmSync(paths.pending, { force: true });
adoptQueue(config().target);

const currentDeck = (cfg = config()) => db.deckId(cfg.native, cfg.target);

function reviveCard(stored) {
  if (!stored) return null;
  const due = new Date(stored.due);
  if (Number.isNaN(due.getTime())) return createEmptyCard(new Date());
  const lastReview = stored.last_review ? new Date(stored.last_review) : undefined;
  return {
    due,
    stability: stored.stability,
    difficulty: stored.difficulty,
    elapsed_days: stored.elapsed_days,
    scheduled_days: stored.scheduled_days,
    reps: stored.reps,
    lapses: stored.lapses,
    state: stored.state,
    learning_steps: stored.learning_steps || 0,
    last_review: lastReview && !Number.isNaN(lastReview.getTime()) ? lastReview : undefined,
  };
}

const LEARNING_STATES = new Set([1, 3]);

function deck(now = new Date(), cfg = config()) {
  const id = currentDeck(cfg);
  const cards = db.cardsOfDeck(id);
  const state = db.stateOfDeck(id);

  const due = cards.filter((card) => {
    const entry = state.get(card.id);
    if (!entry) return false;
    return new Date(entry.due) <= now || LEARNING_STATES.has(Number(entry.state));
  });

  return { id, state, cards, due };
}

function stats(cfg = config(), loaded = deck(new Date(), cfg)) {
  const { id, state, cards, due } = loaded;
  const seen = cards.filter((card) => state.has(card.id));

  const streak = analytics.weeklyStreak(id, cfg.weeklyGoal);

  return {
    total: cards.length,
    seen: seen.length,
    learned: seen.filter((card) => isLearned(state.get(card.id))).length,
    due_now: due.length,
    streak: streak.days,
    weekly: streak,
    reviewed_today: db.reviewsToday(id),
    daily_limit: cfg.dailyLimit,
    wild_7: db.countReviewsWithMode(id, 'wild', analytics.shiftDay(-6)),
    mastery: cards.length
      ? cards.reduce((sum, card) => sum + masteryOf(state.get(card.id)), 0) / cards.length
      : 0,
    activity: analytics
      .reviewsPerDay(id, ACTIVITY_DAYS)
      .map(({ day, value }) => ({ date: day, reviews: value })),
    categories: bucketStats(enabledCategories(cfg), cards, state, (card) => card.category),
    levels: bucketStats(CEFR_LEVELS, cards, state, (card) => card.cefr),
    hardest: seen
      .map((card) => ({
        front: card.front,
        back: card.back,
        category: card.category,
        cefr: card.cefr,
        lapses: state.get(card.id).lapses,
        difficulty: state.get(card.id).difficulty,
      }))
      .sort((a, b) => b.lapses - a.lapses || b.difficulty - a.difficulty)
      .slice(0, 5),
    usage: usageTotals(),
  };
}

function intervals(id, now = new Date()) {
  const stored = db.stateOfCard(id);
  const previous = stored ? reviveCard(stored) : createEmptyCard(now);
  const preview = scheduler.repeat(previous, now);
  const out = {};
  for (const rating of GRADES) {
    const next = preview[rating]?.card;
    out[rating] = next ? { due: next.due, days: next.scheduled_days } : null;
  }
  return out;
}

function grade(id, rating, { mode = 'flashcards', ms = 0, sessionId = null, deckId = null } = {}) {
  const cfg = config();
  const target = deckId ?? currentDeck(cfg);
  const stored = db.stateOfCard(id);
  const isNew = !stored;
  const now = new Date();
  const previous = isNew ? createEmptyCard(now) : reviveCard(stored);
  const { card } = scheduler.next(previous, now, rating);

  db.tx(() => {
    db.saveState(id, target, card);
    const row = db.cardById(id);
    const ability = db.abilityOf(target);
    const next = level.update(ability, {
      rating,
      mode,
      first: isNew,
      cefr: row?.cefr || '',
      difficulty: card.difficulty,
    });
    if (next !== ability) db.saveAbility(target, next);
    db.logReview({
      card_id: id,
      deck_id: target,
      session_id: sessionId,
      ts: now.toISOString(),
      rating,
      mode,
      was_new: isNew,
      duration_ms: ms,
      elapsed_days: card.elapsed_days,
      scheduled_days: card.scheduled_days,
      stability_before: previous.stability,
      stability_after: card.stability,
      difficulty_before: previous.difficulty,
      difficulty_after: card.difficulty,
      state_before: previous.state,
      state_after: card.state,
    });
  });

  return { ok: true, due: card.due, stability: card.stability, mastery: masteryOf(card), learned: isLearned(card) };
}

const cardsByFront = (deckId) =>
  new Map(db.cardsOfDeck(deckId).map((card) => [card.front.toLowerCase(), card]));

function creditOnce(card, mode, deckId) {
  if (!db.stateOfCard(card.id) || db.reviewedTodayWithMode(card.id, mode)) return false;
  grade(card.id, Rating.Good, { mode, deckId });
  return true;
}

function ingestWild(cfg = config()) {
  let counted = 0;
  for (const target of activeTargets(cfg)) {
    const file = wildFile(target);
    const rows = readJsonl(file);
    if (!rows.length) continue;
    writeFileSync(file, '');
    const deckId = db.deckIdIfAny(cfg.native, target);
    if (deckId === null) continue;
    const byFront = cardsByFront(deckId);
    for (const row of rows) {
      const card = byFront.get(String(row.front || '').toLowerCase());
      if (card && creditOnce(card, 'wild', deckId)) counted += 1;
    }
  }
  if (counted) log(`wild reviews counted: ${counted}`);
}

function rewriteRecord(card, cfg) {
  return {
    ts: new Date().toISOString(),
    project: card.project || '',
    session: '',
    source: 'rewrite',
    lang: cfg.native,
    text: card.back,
    example: card.example || '',
    category: card.category || 'everyday',
    cefr: card.cefr || '',
    type: card.type || 'phrase',
    starred: !!card.starred,
    origin: card.id,
    wrong: card.front,
  };
}

function notWorthTapping(cfg) {
  const queued = readJsonl(queueFile(cfg.target))
    .filter((row) => row?.source === 'pick' && typeof row.text === 'string')
    .map((row) => row.text.toLowerCase());
  return new Set([...frequentWords(cfg.target), ...queued]);
}

function deckFronts(cfg) {
  const deckId = db.deckIdIfAny(cfg.native, cfg.target);
  return deckId === null ? [] : cardsByFront(deckId).keys();
}

function pickRecords(words, example, cfg) {
  const sentence = textIn(example, MAX_CHARS.sentence);
  const taken = new Set([...notWorthTapping(cfg), ...deckFronts(cfg)]);
  const seen = new Set();
  const records = [];
  for (const raw of Array.isArray(words) ? words : []) {
    const word = textIn(raw, MAX_CHARS.word);
    const key = word.toLowerCase();
    if (!word || seen.has(key) || taken.has(key)) continue;
    seen.add(key);
    records.push({
      ts: new Date().toISOString(),
      project: '',
      session: '',
      source: 'pick',
      lang: cfg.target,
      text: word,
      example: sentence,
    });
    if (records.length >= RANGES.picks.max) break;
  }
  return records;
}

function deleteCard(id, reason, cfg) {
  const card = db.cardById(id);
  const rewrite = reason === 'wrong-translation';

  db.tx(() => {
    db.junkCard(id, currentDeck(cfg), reason, card.front);
    if (!rewrite) db.retire(card.front);
  });

  if (rewrite) appendJsonl(queueFile(cfg.target), [rewriteRecord(card, cfg)]);
  else saveKnownWords(cfg.target, [...knownWords(cfg.target), ...cardWords(card)]);

  log(`card deleted id=${id} reason=${reason || 'unspecified'}`);
  return { ok: true, front: card.front, id, rewrite, reason };
}

const argv = process.argv.slice(2);
const printJson = (value) => console.log(JSON.stringify(value, null, 2));

const COMMANDS = {
  '--where': () =>
    console.log(
      `plugin  ${PLUGIN_ROOT}\ndeck    ${DATA}\ndb      ${db.DB_FILE}\ndecks   ${decksOnDisk().join(', ') || 'none'}`,
    ),
  '--stats': () => printJson(stats()),
  migrate: () => printJson(migrate({ dryRun: argv.includes('--dry-run') })),
  tidy: () => printJson(tidy({ remove: argv.includes('--remove') })),
  vet: async () => printJson(await repair({ apply: argv.includes('--apply') })),
  peek: () => {
    const cfg = config();
    const card = pickPeek(readJsonl(peekFile(cfg.target)), flag('pick') ?? cfg.peekPick);
    console.log(card ? renderPeek(card, cfg) : 'Nothing to show yet — build some cards first.');
  },
  speech: () => {
    const lang = flag('lang') ?? config().target;
    const command = speech.piperCommand(lang);
    console.log(`provider for ${lang}: ${speech.providerFor(lang) || 'none'}`);
    console.log(
      command
        ? `Piper has a voice for ${lang}. Run this once, by hand:\n\n${command}\n`
        : `Piper has no packaged voice for ${lang} — install eSpeak NG for a robotic but working one.`,
    );
  },
  clone: () => {
    const list = (name) => (flag(name) || '').split(',').filter(Boolean);
    try {
      printJson(
        planClone({ from: flag('from') || '', to: flag('to') || '', categories: list('category'), levels: list('level') }),
      );
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  },
  build: async () => {
    const result = await build({
      target: flag('target') || '',
      onBatch: (n, total, code) => console.log(`Reading batch ${n} of ${total} for ${code}…`),
    });
    console.log(
      result.skipped ||
        (result.batches
          ? `${result.added} card(s) added from ${result.queueCleared} captured record(s).`
          : 'Nothing captured yet — work a while and come back.'),
    );
    for (const failure of result.failures) console.error(`${failure.target}: ${failure.error}`);
  },
  stop: async () => {
    const reply = await fetch(`http://127.0.0.1:${PORT}/stop`, { method: 'POST' }).catch(() => null);
    console.log(
      reply?.ok
        ? `Loanword review stopped; port ${PORT} released.`
        : `Nothing to stop — no trainer answering on port ${PORT}.`,
    );
  },
};

const command = ['--where', '--stats'].find((name) => argv.includes(name)) ?? argv[0];
if (Object.hasOwn(COMMANDS, command ?? '')) {
  await COMMANDS[command]();
  db.close();
  process.exit();
}

const IDLE_MS = Math.max(0, Number(flag('idle') ?? process.env.LOANWORD_IDLE_MINUTES ?? 30) * 60_000);

const LAN = flag('host') === 'lan';
const HOST = LAN ? '0.0.0.0' : '127.0.0.1';
const TOKEN = LAN ? randomBytes(16).toString('hex') : '';

function lanAddress() {
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list || []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address;
    }
  }
  return '127.0.0.1';
}

function authorised(req) {
  if (!TOKEN) return true;
  const url = new URL(req.url, 'http://localhost');
  if (url.searchParams.get('token') === TOKEN) return 'grant';
  const cookie = String(req.headers.cookie || '');
  return cookie.split(';').some((part) => part.trim() === `loanword=${TOKEN}`);
}

const TOO_LARGE = Symbol('too large');

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      resolve(value);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) return settle(TOO_LARGE);
      chunks.push(chunk);
    });
    req.on('aborted', () => settle(null));
    req.on('error', () => settle(null));
    req.on('end', () => {
      if (settled) return;
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        settle(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null);
      } catch {
        settle(null);
      }
    });
  });
}

async function payloadOf(req) {
  const payload = await readBody(req);
  if (payload === TOO_LARGE) refuse(413, `body above ${MAX_BODY_BYTES} bytes`);
  return payload || refuse(400, 'invalid body');
}

const send = (res, code, type, payload) => {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(payload);
};
const json = (res, value, code = 200) =>
  send(res, code, 'application/json; charset=utf-8', JSON.stringify(value));

const UI_ROOT = resolve(join(PLUGIN_ROOT, 'ui'));

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
};

function staticFile(pathname) {
  const requested = resolve(join(UI_ROOT, normalize(decodeURIComponent(pathname))));
  if (requested !== UI_ROOT && !requested.startsWith(UI_ROOT + sep)) return null;
  try {
    if (!statSync(requested).isFile()) return null;
  } catch {
    return null;
  }
  const dot = requested.lastIndexOf('.');
  const type = CONTENT_TYPES[requested.slice(dot).toLowerCase()];
  return type ? { body: readFileSync(requested), type } : null;
}

function filterOf(url) {
  const list = (name) => (url.searchParams.get(name) || '').split(',').filter(Boolean);
  const day = (name) => {
    const value = url.searchParams.get(name) || '';
    return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
  };
  const days = Number(url.searchParams.get('days'));
  return {
    from: day('from'),
    to: day('to'),
    category: list('category'),
    cefr: list('cefr'),
    days: Number.isFinite(days) && days > 0 ? Math.min(400, Math.floor(days)) : undefined,
    limit: Number(url.searchParams.get('limit')) || undefined,
  };
}

const ANALYTICS = {
  summary: analytics.summary,
  calendar: analytics.calendar,
  forecast: analytics.forecast,
  categories: (deckId, filter) => ({ rows: analytics.categories(deckId, filter) }),
  cefr: (deckId, filter) => ({ rows: analytics.cefr(deckId, filter) }),
  memory: analytics.memory,
  retention: analytics.retentionCurve,
  activity: analytics.activity,
  grades: analytics.grades,
  hardest: (deckId, filter) => ({ rows: analytics.hardest(deckId, filter) }),
  sessions: (deckId, filter) => ({ rows: analytics.sessions(deckId, filter) }),
  level: analytics.level,
};

const TTY = !!process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, text) => (TTY ? `\x1b[${code}m${text}\x1b[0m` : text);
const dim = (text) => paint(2, text);
const bold = (text) => paint(1, text);
const VERSION = readJson(join(PLUGIN_ROOT, 'package.json'), null)?.version || '0.0.0';

function banner({ url, cfg, total, due, data, idleMinutes, version = VERSION }) {
  const rows = [
    ['trainer', url],
    ['deck', `${cfg.native} → ${cfg.target} · ${total} card${total === 1 ? '' : 's'} · ${due} due`],
    ['capture', activeTargets(cfg).join(', ')],
    ['data', data],
    ['idle', idleMinutes ? `closes itself after ${idleMinutes} min without a request` : 'stays up until you stop it'],
  ];
  const rule = '─'.repeat(36);
  return [
    dim('┌ ') + bold(`Loanword ${version}`) + dim(` ${rule}`),
    ...rows.map(([key, value]) => `${dim('│')} ${dim(key.padEnd(8))} ${key === 'trainer' ? bold(value) : value}`),
    `${dim('└')} ${dim('ctrl+c or `loanword stop` closes it and releases the port')}`,
  ].join('\n');
}

let idleTimer;
let closing = false;
function quit(reason) {
  if (closing) return;
  closing = true;
  clearTimeout(idleTimer);
  if (TTY) process.stdout.write('\n');
  console.log(dim(`closing (${reason})…`));
  const done = () => {
    db.close();
    console.log(`Loanword closed; port ${PORT} released.`);
    process.exit(0);
  };
  const deadline = setTimeout(done, 1500);
  deadline.unref();
  server.close(() => {
    clearTimeout(deadline);
    done();
  });
  server.closeAllConnections();
}

function keepAlive() {
  if (!IDLE_MS) return;
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => quit(`idle for ${IDLE_MS / 60_000} min`), IDLE_MS);
  idleTimer.unref();
}

class Refusal extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const refuse = (status, message) => {
  throw new Refusal(status, message);
};

const looksLikeId = (id) => typeof id === 'string' && /^[0-9a-f]{10}$/.test(id);
const knownId = (id) => looksLikeId(id) && db.cardExists(id);
const requireCard = (id) => (knownId(id) ? id : refuse(404, 'unknown card id'));

const listOf = (value) => (Array.isArray(value) ? value : []);

function queueAndBuild(target, records) {
  appendJsonl(queueFile(target), records);
  buildInBackground();
}

function trainerState({ cfg }) {
  ingestWild(cfg);
  const now = new Date();
  const loaded = deck(now, cfg);
  const { id, state, cards, due } = loaded;
  const dueIds = new Set(due.map((card) => card.id));
  const builds = queueSizes(cfg);
  const pair = { native: cfg.native, target: cfg.target, cards };
  return {
    config: publicConfig(cfg),
    categories: enabledCategories(cfg),
    levels: CEFR_LEVELS,
    pairs: db.deckPairsWithCounts(),
    uiLanguages: dictionaries(),
    ability: { ...level.estimate(db.abilityOf(id)), floor: cfg.level },
    targets: builds,
    filing: filing.readProgress(),
    queued: builds.reduce((sum, row) => sum + row.queued, 0),
    building: builds.some((row) => row.building),
    speech: speech.status(activeTargets(cfg)),
    peekMatches: peekCandidates(readJsonl(peekFile(cfg.target)), cfg.peekPick).length,
    alphabet: offerAlphabet(pair),
    starter: suggestStarter(pair),
    stats: stats(cfg, loaded),
    usage: usageWindows(),
    cards: cards.map((card) => {
      const entry = state.get(card.id);
      return {
        ...card,
        isNew: !entry,
        isDue: dueIds.has(card.id),
        due: entry?.due ?? null,
        reps: entry?.reps ?? 0,
        lapses: entry?.lapses ?? 0,
        leech: !!entry && entry.lapses >= db.LEECH_LAPSES,
        stability: entry?.stability ?? 0,
        retrievability: analytics.retrievabilityOf(entry, now),
        mastery: masteryOf(entry),
      };
    }),
  };
}

function interfaceStrings({ cfg }) {
  const asked = cfg.uiLang || cfg.native;
  const file = resolve(join(UI_ROOT, 'i18n', `${asked}.json`));
  const strings = file.startsWith(UI_ROOT + sep) ? readJson(file, null) : null;
  const known = !!strings && typeof strings === 'object' && !Array.isArray(strings);
  const lang = known ? asked : 'en';
  const direction = (code) => (isRtl(code) ? 'rtl' : 'ltr');
  return {
    lang,
    dir: direction(lang),
    native: cfg.native,
    target: cfg.target,
    targetDir: direction(cfg.target),
    nativeDir: direction(cfg.native),
    strings: known ? strings : {},
  };
}

function changeSettings({ payload }) {
  let saved;
  try {
    saved = saveSettings(payload);
  } catch (error) {
    if (!(error instanceof SamePairError)) throw error;
    refuse(400, 'the language you write in cannot also be a deck you learn');
  }
  adoptQueue(saved.target);
  const refiled = payload.categories ? db.refileToFallback(enabledCategories(saved)) : 0;
  if (refiled) log(`categories narrowed, ${refiled} card(s) moved to everyday`);
  return { ...publicConfig(saved), refiled };
}

function rebuildCategories({ cfg }) {
  const deckId = db.deckIdIfAny(cfg.native, cfg.target);
  const cards = deckId === null ? 0 : db.countCards(deckId);
  if (!cards) refuse(409, 'nothing in this deck to file');
  const started = filing.rebuildInBackground();
  return { ok: true, started, cards, filing: filing.readProgress() };
}

function clonePreview({ url, cfg }) {
  const from = url.searchParams.get('from') || '';
  const to = url.searchParams.get('to') || cfg.target;
  const source = db.deckIdIfAny(cfg.native, from);
  if (source === null) refuse(404, 'no such deck');
  const skip = copiedInto(cfg.native, to);
  const { category: categories, cefr: levels } = filterOf(url);
  const wanted = selectForClone(db.cardsOfDeck(source), { categories, levels, skip, native: cfg.native });
  return { from, to, count: wanted.length, already: skip.size };
}

function cloneSources({ url, cfg }) {
  const to = url.searchParams.get('to') || cfg.target;
  const skip = copiedInto(cfg.native, to);
  const concepts = conceptsInto(cfg.native, to);
  const sources = db
    .deckPairsWithCounts()
    .filter(({ native, target, total }) => total > 0 && !(native === cfg.native && target === to))
    .map(({ native, target, total }) => {
      const sameNative = native === cfg.native;
      return {
        code: target,
        deck: `${native}>${target}`,
        native,
        translated: !sameNative,
        total,
        fresh: selectForClone(db.cardsOfDeck(db.deckIdIfAny(native, target)), {
          skip,
          concepts: sameNative ? concepts : new Set(),
          native,
        }).length,
      };
    });
  return { to, native: cfg.native, sources };
}

function cloneDecks({ payload, cfg }) {
  const to = String(payload.to || '');
  const asked = Array.isArray(payload.sources) ? payload.sources : [payload.from];
  const from = [...new Set(asked.map((code) => String(code || '').toLowerCase()).filter(Boolean))];
  if (!from.length) refuse(400, 'a clone needs a source deck');
  for (const code of from) {
    const { native, target } = sourcePair(code, cfg.native);
    if (native === cfg.native && target === to) refuse(400, 'a deck cannot be cloned onto itself');
    if (db.deckIdIfAny(native, target) === null) refuse(400, `no ${native}>${target} deck to copy from`);
  }
  try {
    const categories = listOf(payload.categories);
    const levels = listOf(payload.levels);
    const plans = from.map((code) => planClone({ from: code, to, categories, levels }));
    const saved = saveSettings({ target: to });
    buildInBackground();
    return {
      ...plans[plans.length - 1],
      from,
      queued: plans.reduce((sum, plan) => sum + plan.queued, 0),
      config: publicConfig(saved),
    };
  } catch (error) {
    return refuse(400, error.message);
  }
}

function queueAlphabet({ cfg }) {
  const record = alphabetRecord(cfg.native, cfg.target);
  if (!record) refuse(404, 'no alphabet for that language');
  queueAndBuild(cfg.target, [record]);
  return { ok: true, letters: record.letters.length, target: cfg.target };
}

function gradeCard({ payload, cfg }) {
  const rating = Number(payload.rating);
  if (!GRADES.includes(rating)) refuse(400, 'rating must be 1..4');
  const result = grade(requireCard(payload.id), rating, {
    mode: typeof payload.mode === 'string' ? payload.mode.slice(0, 20) : 'flashcards',
    ms: Number(payload.ms) || 0,
    sessionId: Number.isFinite(payload.sessionId) ? payload.sessionId : null,
  });
  writeSnapshots(cfg.native, cfg.target);
  return result;
}

function removeDeck({ payload, cfg }) {
  const native = String(payload.native || '').toLowerCase();
  const target = String(payload.target || '').toLowerCase();
  const deckId = db.deckIdIfAny(native, target);
  if (deckId === null) refuse(404, 'no such deck');

  const removed = db.deleteDeck(deckId);
  const left = db.deckPairsWithCounts().filter((pair) => pair.total > 0);
  const patch = {};
  if (!left.some((pair) => pair.target === target)) {
    patch.targets = (cfg.targets || []).filter((code) => code !== target);
    patch.paused = (cfg.paused || []).filter((code) => code !== target);
    forgetTarget(target);
  }
  if (cfg.native === native && cfg.target === target && left.length) {
    patch.native = left[0].native;
    patch.target = left[0].target;
  }
  const saved = Object.keys(patch).length ? saveSettings(patch) : cfg;
  log(`deck deleted ${JSON.stringify({ native, target, removed })}`);
  return { ok: true, removed, native, target, config: publicConfig(saved) };
}

function duplicateMeanings({ cfg }) {
  const groups = db.conceptsShared(currentDeck(cfg)).map(({ concept, meaning, cards }) => ({
    concept,
    meaning,
    cards: cards.map(({ id, front, back, example, reading, cefr, category, created_at, starred }, index) => ({
      id,
      repeat: cards.slice(0, index).some((earlier) => sameWord(earlier.front, front, cfg.target)),
      front,
      back,
      example,
      reading,
      cefr,
      category,
      created_at,
      isFavorite: starred,
    })),
  }));
  return { native: cfg.native, target: cfg.target, groups };
}

function queueWords({ payload, cfg }) {
  const records = pickRecords(payload.words, payload.example, cfg);
  if (!records.length) refuse(400, 'no words to build');
  queueAndBuild(cfg.target, records);
  return { ok: true, queued: records.length, target: cfg.target };
}

function requestRewrite({ payload, cfg }) {
  const card = db.cardById(requireCard(payload.id));
  queueAndBuild(cfg.target, [rewriteRecord(card, cfg)]);
  return { ok: true, id: card.id };
}

function restoreCard({ payload }) {
  if (!looksLikeId(payload.id)) refuse(404, 'unknown card id');
  db.restoreCard(payload.id);
  return { ok: true, card: db.cardById(payload.id) };
}

function editCard({ payload, cfg }) {
  const id = requireCard(payload.id);
  const patch = {};
  for (const key of ['front', 'back', 'example', 'note', 'reading', 'form']) {
    if (typeof payload[key] === 'string') patch[key] = textIn(payload[key], MAX_CHARS.field);
  }
  if (typeof payload.ipa === 'string') patch.ipa = keepIpa({ ipa: textIn(payload.ipa, MAX_CHARS.ipa) });
  if (payload.category !== undefined) patch.category = normalizeCategory(payload.category);
  if (payload.cefr !== undefined) patch.cefr = normalizeCefr(payload.cefr);
  if (payload.topic !== undefined) patch.topic = normalizeTopic(payload.topic);
  if (patch.front === '' || patch.back === '') refuse(400, 'front and back cannot be empty');
  db.updateCard(id, patch);
  writeSnapshots(cfg.native, cfg.target, { force: true });
  return { ok: true, card: db.cardById(id) };
}

function renameChapter({ payload, cfg }) {
  const category = String(payload.category || '');
  const to = normalizeTopic(payload.to);
  if (!CATEGORIES.includes(category)) refuse(400, 'unknown category');
  if (!to) refuse(400, 'a chapter needs a name');
  const moved = db.renameTopic(currentDeck(cfg), category, normalizeTopic(payload.from), to);
  return { ok: true, moved, topic: to };
}

function startSession({ payload, cfg }) {
  const now = new Date();
  const { id: deckId, state, cards, due } = deck(now, cfg);
  const category = CATEGORIES.includes(payload.category) ? payload.category : '';
  const cefr = CEFR_LEVELS.includes(payload.level) ? payload.level : '';
  const minutes = SESSION_LENGTHS.includes(Number(payload.minutes)) ? Number(payload.minutes) : cfg.sessionMinutes;
  const wantedTopic = normalizeTopic(payload.topic);
  const topic = wantedTopic && cards.some((card) => card.topic === wantedTopic) ? wantedTopic : '';
  const exclude = new Set(listOf(payload.exclude).filter(knownId));
  const include = new Set(listOf(payload.include).slice(0, MAX_IDS).filter(knownId));

  const inScope = (card) =>
    !exclude.has(card.id) &&
    (!category || card.category === category) &&
    (!cefr || card.cefr === cefr) &&
    (!topic || card.topic === topic) &&
    (!include.size || include.has(card.id));

  const hasDistractors = cards.length >= 4;
  const plannable = (card) => {
    const entry = state.get(card.id);
    return {
      id: card.id,
      category: card.category,
      example: card.example,
      front: card.front,
      type: card.type,
      seen: !!entry,
      reps: entry?.reps ?? 0,
      stability: entry?.stability ?? 0,
      retrievability: analytics.retrievabilityOf(entry, now),
      hasDistractors,
    };
  };

  const plan = planSession({
    due: due.filter(inScope).map(plannable),
    fresh: cards.filter((card) => !state.has(card.id) && inScope(card)).map(plannable),
    minutes,
    newLimit: Math.max(0, cfg.dailyLimit - db.newCardsToday(deckId)),
    exercises: cfg.exercises,
  });
  if (!plan.steps.length) refuse(409, 'nothing is due in that group');

  const sessionId = db.openSession(deckId, minutes, plan.steps.length);
  return { sessionId, ...plan, category, level: cefr, topic };
}

function endSession({ payload, cfg }) {
  const id = Number(payload.id);
  if (!Number.isFinite(id)) refuse(400, 'unknown session');
  const totals = db.closeSession(id);
  if (!totals) refuse(404, 'unknown session');
  const { learned, toughest, words } = db.sessionHighlights(id);
  writeSnapshots(cfg.native, cfg.target, { force: true });
  return {
    ...totals,
    accuracy: totals.reviewed ? totals.correct / totals.reviewed : 0,
    learned,
    toughest,
    words,
    produce: cfg.produce !== false && words.length >= 2 && (totals.reviewed || 0) >= 2,
  };
}

async function checkSentence({ payload, cfg }) {
  if (cfg.produce === false) refuse(409, 'production practice is switched off');
  const sentence = textIn(payload.sentence, MAX_CHARS.sentence).normalize('NFC');
  const words = listOf(payload.words)
    .map((word) => textIn(word, MAX_CHARS.context))
    .filter(Boolean)
    .slice(0, 8);
  if (!sentence || words.length < 2) refuse(400, 'write one sentence using two of them');

  let feedback;
  try {
    const effort = effortFor('sentence');
    const answer = await askFull(`The learner wrote:\n${sentence}\n`, () => {}, {
      system: writingBrief(cfg, words),
      effort,
    });
    recordUsage({ kind: 'sentence', model: modelFor(cfg), effort, target: cfg.target, records: 1, cards: 0, ...answer.usage });
    feedback = readFeedback(answer.text, sentence, cfg.target);
  } catch (error) {
    refuse(502, error.message);
  }

  const deckId = currentDeck(cfg);
  const byFront = cardsByFront(deckId);
  const used = [...new Set(feedback.used.map((word) => byFront.get(word.toLowerCase())))].filter(
    (card) => card && db.stateOfCard(card.id),
  );
  for (const card of used) creditOnce(card, 'produce', deckId);
  return { ...feedback, sentence, used: used.map((card) => card.front) };
}

const asCsv = (res, filename, csv) => {
  res.setHeader('content-disposition', `attachment; filename="${filename}"`);
  return send(res, 200, 'text/csv; charset=utf-8', csv);
};

function exportCards({ url, cfg, res }) {
  const wanted = new Set(
    (url.searchParams.get('decks') || '')
      .split(',')
      .map((pair) => pair.trim().toLowerCase())
      .filter(Boolean),
  );
  const cards =
    url.searchParams.get('deck') === 'current'
      ? db.cardsOfDeck(currentDeck(cfg))
      : loadCards().filter((card) => !wanted.size || wanted.has(`${card.native}>${card.target}`));
  const csv = toCsv(cards, cfg);
  writeCsv(csv);
  asCsv(res, 'loanword.csv', csv);
}

const homePage = ({ res }) =>
  send(res, 200, CONTENT_TYPES['.html'], readFileSync(join(UI_ROOT, 'index.html')));

const ROUTES = {
  'GET /': homePage,
  'GET /index.html': homePage,
  'POST /stop': () => {
    setTimeout(() => quit('asked to stop'), 50);
    return { ok: true };
  },

  'GET /state': trainerState,
  'GET /stats': ({ cfg }) => stats(cfg),
  'GET /due': ({ cfg }) => {
    const { state, due } = deck(new Date(), cfg);
    return {
      config: { native: cfg.native, target: cfg.target, limit: cfg.dailyLimit },
      cards: due.map((card) => ({ ...card, isNew: !state.has(card.id) })),
    };
  },
  'GET /settings': ({ cfg }) => ({ ...publicConfig(cfg), version: VERSION }),
  'POST /settings': changeSettings,
  'GET /i18n': interfaceStrings,

  'POST /build': () => ({ ok: true, started: buildInBackground(), targets: queueSizes() }),
  'GET /build/status': () => ({ targets: queueSizes(), filing: filing.readProgress() }),
  'GET /queue': () => ({ profiles: queuePreview() }),
  'POST /queue/drop': ({ payload }) => {
    const { dropped, stopped } = dropQueued(Array.isArray(payload.keys) ? payload.keys : [payload.key]);
    return { ok: true, dropped, stopped, profiles: queuePreview() };
  },
  'POST /categories/rebuild': rebuildCategories,

  'GET /speech/status': ({ cfg }) => speech.status(activeTargets(cfg)),
  'GET /speech': async ({ url, cfg, res }) => {
    const lang = url.searchParams.get('lang') || cfg.target;
    const rendered = await speech.render(url.searchParams.get('text') || '', lang);
    if (!rendered) refuse(404, 'no offline voice for that language');
    send(res, 200, 'audio/wav', readFileSync(rendered.file));
  },

  'GET /clone/preview': clonePreview,
  'GET /clone/sources': cloneSources,
  'POST /clone': cloneDecks,
  'POST /alphabet': queueAlphabet,
  'POST /deck/delete': removeDeck,
  'GET /duplicates': duplicateMeanings,

  'GET /intervals': ({ url }) => intervals(requireCard(url.searchParams.get('id'))),
  'GET /cloze': ({ url }) =>
    clozeOf(db.cardById(requireCard(url.searchParams.get('id')))) || { error: 'no cloze for this card' },
  'POST /grade': gradeCard,
  'POST /favorite': ({ payload }) => {
    const on = payload.on !== false;
    db.setStar(requireCard(payload.id), on);
    return { ok: true, favorite: on };
  },
  'POST /known': ({ payload }) => {
    const on = payload.on !== false;
    db.setKnown(requireCard(payload.id), on);
    return { ok: true, known: on };
  },
  'POST /card': editCard,
  'POST /delete': ({ payload, cfg }) =>
    deleteCard(requireCard(payload.id), textIn(payload.reason, MAX_CHARS.reason), cfg),
  'POST /restore': restoreCard,
  'POST /rewrite': requestRewrite,
  'POST /topic/rename': renameChapter,
  'GET /stopwords': ({ cfg }) => ({ lang: cfg.target, skip: [...notWorthTapping(cfg)] }),
  'POST /words': queueWords,

  'POST /session/start': startSession,
  'POST /session/end': endSession,
  'POST /produce': checkSentence,

  'GET /export.csv': exportCards,
  'GET /api/analytics/export.csv': ({ url, cfg, res }) =>
    asCsv(res, 'loanword-analytics.csv', analytics.exportCsv(currentDeck(cfg), filterOf(url))),
};

for (const [name, report] of Object.entries(ANALYTICS)) {
  ROUTES[`GET /api/analytics/${name}`] = ({ url, cfg }) => {
    const started = performance.now();
    const body = report(currentDeck(cfg), filterOf(url));
    return { ...body, ms: Math.round((performance.now() - started) * 100) / 100 };
  };
}

async function respond(req, res, url) {
  const route = ROUTES[`${req.method} ${url.pathname}`];
  if (!route) {
    const file = req.method === 'GET' ? staticFile(url.pathname) : null;
    if (!file) refuse(404, url.pathname.startsWith('/api/analytics/') ? 'unknown report' : 'not found');
    return send(res, 200, file.type, file.body);
  }
  const payload = req.method === 'POST' ? await payloadOf(req) : null;
  const body = await route({ url, payload, res, cfg: config() });
  return res.writableEnded ? undefined : json(res, body);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  keepAlive();
  try {
    const pass = authorised(req);
    if (!pass) refuse(401, 'this trainer needs the token from its own start-up line');
    if (pass === 'grant') {
      res.setHeader('set-cookie', `loanword=${TOKEN}; Path=/; SameSite=Strict; Max-Age=604800`);
    }
    await respond(req, res, url);
  } catch (error) {
    if (!(error instanceof Refusal)) log(`serve ${url.pathname}: ${error?.stack || error}`);
    if (res.headersSent) return res.end();
    json(res, { error: String(error?.message || error) }, error.status || 500);
    if (error.status === 413) req.destroy();
  }
});

server.requestTimeout = 30_000;
server.headersTimeout = 10_000;
server.keepAliveTimeout = 5_000;

let replacing = 0;

async function replaceOlder() {
  if (replacing) return replacing < 30;
  const base = `http://127.0.0.1:${PORT}`;
  const signal = AbortSignal.timeout(2000);
  const running = await fetch(`${base}/settings`, { signal }).then((res) => (res.ok ? res.json() : null)).catch(() => null);
  if (!running?.native || !running.target) return false;
  if (VERSION.localeCompare(running.version || '', 'en', { numeric: true }) <= 0) return false;
  console.log(`Replacing the older trainer with Loanword ${VERSION}…`);
  const reply = await fetch(`${base}/stop`, { method: 'POST', signal }).catch(() => null);
  return !!reply?.ok;
}

server.on('error', async (err) => {
  if (err.code === 'EADDRINUSE') {
    if (await replaceOlder()) {
      replacing += 1;
      return setTimeout(() => server.listen(PORT, HOST), 100);
    }
    console.log(`Loanword is already running at http://localhost:${PORT}`);
    process.exit(0);
  }
  log(`serve listen: ${err?.stack || err}`);
  console.error(String(err));
  process.exit(1);
});

process.on('unhandledRejection', (err) => log(`serve unhandled rejection: ${err?.stack || err}`));

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => quit(signal));
}

if (buildBeforeServing(db.totalCards(), queueSizes().reduce((sum, row) => sum + row.queued, 0))) {
  console.log('First run — building your cards, this takes a minute…');
  await build({ onBatch: (n, total, code) => console.log(`  batch ${n} of ${total} for ${code}…`) }).catch((error) =>
    console.error(`Build failed, nothing was lost: ${error.message}`),
  );
}

ingestWild();
speech.warm(activeTargets(config()));

server.listen(PORT, HOST, () => {
  const host = LAN ? lanAddress() : 'localhost';
  const url = `http://${host}:${PORT}${TOKEN ? `/?token=${TOKEN}` : ''}`;
  const cfg = config();
  const { cards, due } = deck(new Date(), cfg);
  writeSnapshots(cfg.native, cfg.target, { force: true });
  console.log(
    banner({ url, cfg, total: cards.length, due: due.length, data: tildify(DATA), idleMinutes: IDLE_MS / 60_000 }),
  );
  keepAlive();

  if (buildInBackground()) console.log(dim('building cards from the queue in the background…'));
  if (argv.includes('--no-open') || LAN) return;
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  spawn(opener, [url], { stdio: 'ignore', detached: true, shell: process.platform === 'win32' })
    .on('error', () => {})
    .unref();
});
