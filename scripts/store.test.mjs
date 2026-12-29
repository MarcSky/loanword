import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { isLanguage } from './lang.mjs';

const DATA = mkdtempSync(join(tmpdir(), 'loanword-store-'));
process.env.CLAUDE_PLUGIN_DATA = DATA;

const {
  adoptStranded,
  appendJsonl,
  bucketStats,
  cardId,
  cardWords,
  commit,
  config,
  fallbackPair,
  normalizeCategory,
  normalizeCefr,
  normalizeTopic,
  recordUsage,
  usageTotals,
  usageWindows,
  dropFromQueue,
  saveKnownWords,
  forgetTarget,
  sanitizeSettings,
  seedSettings,
  saveSettings,
  mirrorPluginConfig,
  fileSize,
  frequentWords,
  isLearned,
  knownSnapshot,
  knownWords,
  loadCards,
  peekFile,
  frontsFile,
  knownFile,
  wildFile,
  forgetSnapshots,
  readLines,
  queueFile,
  readingWanted,
  writeSnapshots,
  PEEK_ROWS,
  FRONTS_ROWS,
  CODES,
  maskKey,
  masteryOf,
  paths,
  publicConfig,
  decksOnDisk,
  facing,
  SamePairError,
  sidedByRecord,
  readJson,
  readJsonl,
  resolveData,
  retireKey,
  sameWord,
  tildify,
  writeJson,
} = await import('./store.mjs');

const db = await import('./db.mjs');
const cardsForPair = ({ native, target }) => db.cardsOfDeck(db.deckId(native, target));
const { migrate } = await import('./migrate.mjs');

const scratch = [];
const temp = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
};

function wipeDeck() {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) rmSync(`${paths.db}${suffix}`, { force: true });
  rmSync(paths.cards, { force: true });
  rmSync(`${paths.cards}.migrated`, { force: true });
  rmSync(paths.state, { force: true });
  rmSync(`${paths.state}.migrated`, { force: true });
}

function seedDeck(rows, state = {}) {
  wipeDeck();
  appendJsonl(paths.cards, rows);
  if (Object.keys(state).length) writeJson(paths.state, state);
  return migrate();
}

test('config falls back to sane defaults', () => {
  delete process.env.CLAUDE_PLUGIN_OPTION_NATIVE_LANG;
  delete process.env.CLAUDE_PLUGIN_OPTION_DAILY_LIMIT;
  const cfg = config();
  assert.equal(cfg.native, 'es');
  assert.equal(cfg.target, 'en');
  assert.equal(cfg.mode, 'both');
  assert.equal(cfg.dailyLimit, 15);
  assert.equal(cfg.autoBuild, false, 'nothing is built behind the learner until they ask for it');
  assert.equal(cfg.model, 'sonnet', 'the model that follows the lexis rules writes the cards');
});

test('config rejects nonsense daily limits instead of trusting them', () => {
  for (const [value, expected] of [
    ['0', 15],
    ['-5', 15],
    ['abc', 15],
    ['', 15],
    ['7', 7],
    ['7.9', 7],
    ['99999', 100],
  ]) {
    process.env.CLAUDE_PLUGIN_OPTION_DAILY_LIMIT = value;
    assert.equal(config().dailyLimit, expected, `daily_limit=${value}`);
  }
  delete process.env.CLAUDE_PLUGIN_OPTION_DAILY_LIMIT;
});

test('a setting outside its range is refused, so the stored one survives', () => {
  assert.deepEqual(sanitizeSettings({ dailyLimit: 101 }), {}, 'a hundred new cards a day is the ceiling');
  assert.deepEqual(sanitizeSettings({ dailyLimit: 2 }), {});
  assert.deepEqual(sanitizeSettings({ dailyLimit: 100 }), { dailyLimit: 100 });
  assert.deepEqual(sanitizeSettings({ weeklyGoal: 8 }), {});
  assert.deepEqual(sanitizeSettings({ peekEvery: 121 }), {});
  assert.deepEqual(sanitizeSettings({ peekEvery: 120 }), { peekEvery: 120 });
  assert.deepEqual(sanitizeSettings({ sessionMinutes: 12 }), {}, 'a session is five, ten or fifteen minutes');
});

test('readJsonl skips torn lines instead of failing the whole file', () => {
  const file = join(DATA, 'torn.jsonl');
  writeFileSync(file, '{"a":1}\nnot json at all\n\n{"b":2}\n"a bare string"\n[1,2]\n');
  assert.deepEqual(readJsonl(file), [{ a: 1 }, { b: 2 }, [1, 2]]);
});

test('readJsonl on a missing file is empty, not an error', () => {
  assert.deepEqual(readJsonl(join(DATA, 'nope.jsonl')), []);
  assert.equal(fileSize(join(DATA, 'nope.jsonl')), 0);
});

test('readJson returns the fallback for missing, corrupt and null files', () => {
  const file = join(DATA, 'broken.json');
  assert.deepEqual(readJson(join(DATA, 'missing.json'), { d: 1 }), { d: 1 });
  writeFileSync(file, '{not json');
  assert.deepEqual(readJson(file, { d: 1 }), { d: 1 });
  writeFileSync(file, 'null');
  assert.deepEqual(readJson(file, { d: 1 }), { d: 1 });
});

test('writeJson replaces the file atomically and leaves no temp behind', () => {
  const file = join(DATA, 'atomic.json');
  writeJson(file, { a: 1 });
  writeJson(file, { a: 2 });
  assert.deepEqual(readJson(file, null), { a: 2 });
  assert.equal(fileSize(`${file}.${process.pid}.tmp`), 0, 'temp file was renamed away');
});

test('appendJsonl on an empty batch touches nothing', () => {
  const file = join(DATA, 'empty.jsonl');
  appendJsonl(file, []);
  assert.equal(fileSize(file), 0);
});

test('cardId is stable, content-derived and collision-free across content', () => {
  const a = { front: 'revertir la migración', back: 'roll back the migration' };
  assert.equal(cardId(a), cardId({ ...a, example: 'irrelevant to identity' }));
  assert.notEqual(cardId(a), cardId({ ...a, back: 'revert the migration' }));
  assert.match(cardId(a), /^[0-9a-f]{10}$/);
});

test('tildify hides the username and leaves foreign paths alone', () => {
  assert.equal(tildify(join(homedir(), 'work', 'api')), '~/work/api');
  assert.equal(tildify('/opt/shared'), '/opt/shared');
  assert.equal(tildify(undefined), undefined);
});

test('migration drops malformed rows and de-duplicates by content', () => {
  wipeDeck();
  writeFileSync(
    paths.cards,
    [
      JSON.stringify({ front: 'uno', back: 'one' }),
      JSON.stringify({ front: 'uno', back: 'one' }),
      JSON.stringify({ front: '   ', back: 'blank front' }),
      JSON.stringify({ front: 'dos', back: 42 }),
      JSON.stringify({ back: 'no front' }),
      'garbage',
      JSON.stringify({ front: 'dos', back: 'two' }),
    ].join('\n') + '\n',
  );
  migrate();
  const cards = loadCards();
  assert.deepEqual(cards.map((c) => c.front).sort(), ['dos', 'uno']);
  assert.ok(cards.every((c) => /^[0-9a-f]{10}$/.test(c.id)));
});

test('a second migration run is a no-op, and the JSONL is moved aside', () => {
  assert.equal(existsSync(paths.cards), false, 'the source file is renamed once it is imported');
  assert.ok(existsSync(`${paths.cards}.migrated`), 'and kept, never deleted');
  const before = loadCards().length;
  assert.deepEqual(migrate(), { migrated: false, reason: 'nothing to migrate' });
  assert.equal(loadCards().length, before);
});

test('knownWords ignores rubbish and lowercases what it keeps', () => {
  saveKnownWords('zz', new Set(['Alpha', 'beta', 7, null, '  ']));
  assert.deepEqual([...knownWords('zz')].sort(), ['alpha', 'beta']);
  assert.equal(knownWords('qq').size, 0, 'a language with nothing learned is simply empty');
});

test('the hook reads a plain-text snapshot, never the database', () => {
  saveKnownWords('zz', new Set(['gamma']));
  const snapshot = knownSnapshot('zz');
  assert.ok(snapshot.has('alpha') && snapshot.has('gamma'));
  assert.deepEqual([...snapshot].sort(), [...knownWords('zz')].sort(), 'the file mirrors the table exactly');
  assert.equal(knownSnapshot('qq').size, 0);
});

test('a language that is gone leaves no files and no known words behind', () => {
  saveKnownWords('yy', new Set(['spurious']));
  const files = [queueFile('yy'), knownFile('yy'), frontsFile('yy'), peekFile('yy'), wildFile('yy')];
  for (const file of files) writeFileSync(file, 'x');
  mkdirSync(paths.audio, { recursive: true });
  const mine = join(paths.audio, 'yy-abc.wav');
  const theirs = join(paths.audio, 'zz-abc.wav');
  writeFileSync(mine, '');
  writeFileSync(theirs, '');

  forgetTarget('yy');

  for (const file of files) assert.ok(!existsSync(file), basename(file));
  assert.equal(knownWords('yy').size, 0);
  assert.ok(!existsSync(mine), 'its cached speech goes too');
  assert.ok(existsSync(theirs), 'another language keeps hers');
  assert.doesNotThrow(() => forgetTarget('yy'), 'and forgetting twice is not an error');
});

test('commit refuses anything that is not an array', () => {
  for (const bad of [null, undefined, 'cards', 42, { front: 'x' }]) {
    assert.throws(() => commit(bad), TypeError);
  }
});

test('commit drops invalid cards, stamps provenance and clears the queue', () => {
  writeFileSync(paths.cards, '');
  appendJsonl(queueFile(config().target), [
    { ts: '2026-08-01T00:00:00Z', project: '~/work/api', source: 'prompt', text: 'revertir la migración' },
    { ts: '2026-08-02T00:00:00Z', project: '~/work/web', source: 'session', words: ['quorum', 'stale'] },
  ]);

  const result = commit([
    { type: 'phrase', front: 'revertir la migración', back: 'roll back the migration', keywords: ['roll back', 7] },
    { type: 'word', front: 'quorum', back: 'quórum' },
    { front: '', back: 'no front' },
    { front: 'no back', back: '   ' },
    null,
    'not an object',
    { front: 'x'.repeat(5000), back: 'oversized' },
    { n: 1, type: 'word', front: 'stale', back: 'obsoleto' },
  ]);

  assert.equal(result.added, 4, 'blank, null and non-object entries never reach the deck');
  assert.equal(result.queueCleared, 2);
  assert.equal(fileSize(queueFile(config().target)), 0);

  const [phrase, word, oversized] = result.cards;
  assert.equal(phrase.project, '~/work/api', 'matched to the line it came from');
  assert.equal(phrase.ts, '2026-08-01T00:00:00Z');
  assert.deepEqual(phrase.keywords, ['roll back'], 'non-string keywords are dropped');
  assert.equal(word.project, '~/work/web');
  assert.equal(word.type, 'word');
  assert.ok(oversized.front.length <= 2000, 'fields are length-capped');
  assert.equal(result.cards[3].project, '~/work/web', 'a numbered card points at its record, whatever its text');
  assert.equal(result.cards[3].ts, '2026-08-02T00:00:00Z');

  const known = knownWords();
  assert.ok(known.has('quorum'));
  assert.ok(known.has('stale'), 'words the agent rejected still count as seen');
  assert.ok(known.has('roll back'));
});

test('a note survives commit, and an absent one is empty rather than undefined', () => {
  const { cards } = commit([
    { front: 'ir', back: 'to go', note: 'fully irregular: ir/fui — memorise it' },
    { front: 'sensible', back: 'sensato' },
  ]);
  assert.equal(cards[0].note, 'fully irregular: ir/fui — memorise it');
  assert.equal(cards[1].note, '');
});

test('commit is idempotent for identical cards', () => {
  const before = loadCards().length;
  commit([{ type: 'word', front: 'quorum', back: 'quórum' }]);
  assert.equal(loadCards().length, before, 'same content, same id, one card');
});

test('one word in two inflections is the same word, two words for one meaning are not', () => {
  assert.equal(sameWord('hamburger meniu', 'hamburgeris meniu'), true);
  assert.equal(sameWord('Hamburger-meniu', 'hamburger meniu'), true);
  assert.equal(sameWord('stor', 'diger'), false, 'synonyms are two cards, not one');
  assert.equal(sameWord('roll back', 'roll back the migration'), false, 'a longer phrase is its own card');
  assert.equal(sameWord('a', 'an'), false, 'a one-letter stem proves nothing');
  assert.equal(sameWord('', 'anything'), false);
});

test('commit refuses another wording of a card the deck already holds', () => {
  const pair = { native: 'ru', target: 'ka' };
  const first = commit([{ front: 'ჰამბურგერ მენიუ', back: 'гамбургер меню' }], pair);
  assert.equal(first.added, 1);

  const again = commit(
    [
      { front: 'ჰამბურგერის მენიუ', back: 'меню-гамбургер' },
      { front: 'ბურგერნიკი', back: 'гамбургер меню' },
    ],
    pair,
  );
  assert.equal(again.added, 1, 'the inflected repeat is dropped, the other word for it is kept');
  assert.equal(again.dropped, 1);
  assert.equal(again.cards[0].front, 'ბურგერნიკი');

  const fronts = cardsForPair(pair).map((card) => card.front);
  assert.deepEqual(fronts.sort(), ['ბურგერნიკი', 'ჰამბურგერ მენიუ']);
});

test('two spellings of one meaning in a single batch land as one card', () => {
  const pair = { native: 'ru', target: 'hu' };
  const out = commit(
    [
      { front: 'visszagörgetés', back: 'откатить' },
      { front: 'visszagörgetése', back: 'Откатить!' },
    ],
    pair,
  );
  assert.equal(out.added, 1);
  assert.equal(out.dropped, 1);
});

test('an unknown card type is normalised rather than trusted', () => {
  const { cards } = commit([{ type: 'sql; drop', front: 'nuevo', back: 'new' }]);
  assert.equal(cards[0].type, 'phrase');
});

test('commit survives a source file that already holds junk', () => {
  wipeDeck();
  writeFileSync(paths.cards, 'garbage\n{"front":"ok","back":"fine"}\n');
  migrate();
  const { added } = commit([{ front: 'otro', back: 'another' }]);
  assert.equal(added, 1);
  assert.deepEqual(loadCards().map((c) => c.front).sort(), ['ok', 'otro']);
});

test('sanitizeSettings keeps well-formed values and drops everything else', () => {
  const clean = sanitizeSettings({
    native: 'DE',
    target: 'en',
    mode: 'active',
    dailyLimit: 22.7,
    autoBuild: false,
    level: 'B2',
    theme: 'dark',
    studyMode: 'learn',
    somethingElse: 'ignored',
  });
  assert.deepEqual(clean, {
    native: 'de',
    target: 'en',
    mode: 'active',
    dailyLimit: 22,
    autoBuild: false,
    level: 'B2',
    theme: 'dark',
    studyMode: 'learn',
  });
});

test('sanitizeSettings refuses malformed values rather than storing them', () => {
  const clean = sanitizeSettings({
    native: '../etc/passwd',
    target: 'english',
    mode: 'everything',
    dailyLimit: -5,
    autoBuild: 'yes',
    level: 'D1',
    theme: 'neon',
    studyMode: 'match',
    __proto__: { polluted: true },
  });
  assert.deepEqual(clean, {});
  assert.equal({}.polluted, undefined);
});

test('an API key is kept whole on disk and shown only by its ends', () => {
  const key = `sk-ant-api03-${'x'.repeat(40)}`;
  assert.deepEqual(sanitizeSettings({ apiKey: key }), { apiKey: key });
  assert.deepEqual(sanitizeSettings({ apiKey: `  ${key}  ` }), { apiKey: key }, 'a pasted key brings whitespace with it');
  assert.deepEqual(sanitizeSettings({ apiKey: 'hunter2' }), {}, 'something that is not a key is refused, never stored');
  assert.deepEqual(sanitizeSettings({ apiKey: maskKey(key) }), {}, 'and the mask can never be saved back over the key');
  assert.deepEqual(sanitizeSettings({ apiKey: '' }), { apiKey: '' }, 'the empty string is how the switch is turned off');

  assert.equal(maskKey(key), `sk-ant-api…${key.slice(-4)}`);
  assert.equal(maskKey(''), '', 'no key, nothing to show');

  saveSettings({ apiKey: key });
  assert.equal(config().apiKey, key, 'the builder reads the whole key');
  assert.equal(publicConfig().apiKey, maskKey(key), 'the browser is only ever told the ends of it');
  saveSettings({ apiKey: '' });
  assert.equal(publicConfig().apiKey, '');
});

test('sanitizeSettings survives a body that is not an object', () => {
  for (const value of [null, undefined, 'string', 42, [1, 2]]) {
    assert.deepEqual(sanitizeSettings(value), {});
  }
});

test('saveSettings overrides the install-time answers and merges across writes', () => {
  process.env.CLAUDE_PLUGIN_OPTION_TARGET_LANG = 'en';
  process.env.CLAUDE_PLUGIN_OPTION_DAILY_LIMIT = '15';

  assert.equal(config().target, 'en');

  saveSettings({ target: 'ja' });
  assert.equal(config().target, 'ja');
  assert.equal(config().dailyLimit, 15, 'an untouched key still falls back to the env answer');

  saveSettings({ dailyLimit: 30 });
  assert.equal(config().target, 'ja', 'the earlier write survives the second one');
  assert.equal(config().dailyLimit, 30);

  writeJson(paths.settings, {});
  delete process.env.CLAUDE_PLUGIN_OPTION_TARGET_LANG;
  delete process.env.CLAUDE_PLUGIN_OPTION_DAILY_LIMIT;
});

test('an unknown or missing category falls back to everyday', () => {
  assert.equal(normalizeCategory('engineering'), 'engineering');
  assert.equal(normalizeCategory('  Process '), 'process');
  assert.equal(normalizeCategory('vocabulary'), 'everyday');
  assert.equal(normalizeCategory(undefined), 'everyday');
  assert.equal(normalizeCategory(42), 'everyday');
});

test('cefr is constrained to the six levels and never guessed', () => {
  assert.equal(normalizeCefr('b1'), 'B1');
  assert.equal(normalizeCefr('C2'), 'C2');
  assert.equal(normalizeCefr('B1+'), 'B1');
  assert.equal(normalizeCefr('D1'), '');
  assert.equal(normalizeCefr('intermediate'), '');
  assert.equal(normalizeCefr(undefined), '');
});

test('commit stamps a category and a level onto every card it writes', () => {
  writeFileSync(paths.queue, '');
  writeFileSync(paths.cards, '');
  const { cards } = commit([
    { type: 'word', front: 'bottleneck', back: 'cuello de botella', category: 'engineering', cefr: 'b2' },
    { type: 'phrase', front: 'ir al grano', back: 'get to the point', category: 'nonsense', cefr: 'X9' },
  ]);
  assert.deepEqual(
    cards.map((card) => [card.category, card.cefr]),
    [
      ['engineering', 'B2'],
      ['everyday', ''],
    ],
  );
});

test('cards written before categories existed still load into a real bucket', () => {
  writeFileSync(paths.cards, '');
  appendJsonl(paths.cards, [{ type: 'word', front: 'legacy', back: 'heredado' }]);
  const [card] = loadCards();
  assert.equal(card.category, 'everyday');
  assert.equal(card.cefr, '');
});

function resetDecks() {
  writeJson(paths.settings, {});
  writeJson(paths.known, {});
  wipeDeck();
  writeFileSync(paths.queue, '');
  delete process.env.CLAUDE_PLUGIN_OPTION_NATIVE_LANG;
  delete process.env.CLAUDE_PLUGIN_OPTION_TARGET_LANG;
}

test('cards are stamped with the pair they were built for', () => {
  resetDecks();
  saveSettings({ native: 'es', target: 'en' });
  commit([{ type: 'word', front: 'bottleneck', back: 'cuello de botella' }]);
  saveSettings({ target: 'pl' });
  commit([{ type: 'word', front: 'wdrożenie', back: 'despliegue' }]);

  const pairs = db.deckPairsWithCounts().sort((a, b) => a.target.localeCompare(b.target));
  assert.deepEqual(pairs, [
    { native: 'es', target: 'en', total: 1, due: 0 },
    { native: 'es', target: 'pl', total: 1, due: 0 },
  ]);
  assert.equal(loadCards().length, 2, 'both decks live in the same file');
});

test('opening one deck hides the others without touching them', () => {
  const before = loadCards().length;

  const polish = cardsForPair({ native: 'es', target: 'pl' });
  assert.deepEqual(polish.map((card) => card.front), ['wdrożenie']);

  const english = cardsForPair({ native: 'es', target: 'en' });
  assert.deepEqual(english.map((card) => card.front), ['bottleneck']);

  assert.equal(loadCards().length, before, 'reading one deck never disturbs the other');
});

test('the two decks get distinct ids, so their schedules cannot collide', () => {
  const same = { type: 'word', front: 'ok', back: 'ok' };
  assert.notEqual(
    cardId({ ...same, native: 'es', target: 'en' }),
    cardId({ ...same, native: 'es', target: 'pl' }),
  );
  assert.equal(
    cardId(same),
    cardId({ ...same, target: '' }),
    'a card with no pair keeps the id it already had on disk',
  );
});

test('cards written before decks existed are pinned by the migration, not by a later switch', () => {
  resetDecks();
  saveSettings({ native: 'es', target: 'en' });
  seedDeck([{ type: 'word', front: 'legacy', back: 'heredado' }]);

  assert.equal(cardsForPair({ native: 'es', target: 'en' }).length, 1, 'pinned to the pair open at migration');

  saveSettings({ target: 'de' });
  assert.equal(cardsForPair({ native: 'es', target: 'de' }).length, 0, 'a later switch opens an empty deck');
  assert.equal(cardsForPair({ native: 'es', target: 'en' }).length, 1, 'and never moves the old one');

  saveSettings({ target: 'it' });
  assert.equal(cardsForPair({ native: 'es', target: 'en' }).length, 1);
});

test('dropping a language from the capture list stays dropped', () => {
  resetDecks();
  saveSettings({ native: 'en', target: 'es' });
  saveSettings({ targets: ['de', 'ka'] });
  assert.deepEqual(config().targets.sort(), ['de', 'es', 'ka'], 'the open deck is always captured');

  const saved = saveSettings({ targets: ['de', 'es'] });
  assert.deepEqual(saved.targets.sort(), ['de', 'es'], 'a deleted deck does not come back from the stored list');

  saveSettings({ dailyLimit: 20 });
  assert.deepEqual(config().targets.sort(), ['de', 'es'], 'a patch about something else leaves the list alone');
});

test('legacyPair cannot be set from a request body', () => {
  resetDecks();
  saveSettings({ native: 'es', target: 'en', legacyPair: { native: 'zz', target: 'zz' } });
  assert.deepEqual(fallbackPair(), { native: 'es', target: 'en' });
});

test('known words are tracked per target language', () => {
  resetDecks();
  saveKnownWords('en', new Set(['however', 'bottleneck']));
  assert.ok(knownWords('en').has('however'));
  assert.equal(knownWords('pl').size, 0, 'meeting a word in English says nothing about Polish');

  saveKnownWords('pl', new Set(['wdrożenie']));
  assert.ok(knownWords('en').has('however'), 'the second language does not evict the first');
  assert.ok(knownWords('pl').has('wdrożenie'));
});

test('a stop-list ships for every language the picker offers', () => {
  for (const code of CODES) {
    const words = frequentWords(code);
    assert.ok(words.size >= 300, `${code} has only ${words.size} stop-words`);
    assert.ok(![...words].some((word) => /\d/.test(word)), `${code} has a digit in its stop-list`);
    assert.ok(![...words].some((word) => word !== word.toLowerCase()), `${code} is not lowercase throughout`);
  }
});

test('the English stop-list holds the words that were leaking through', () => {
  const english = frequentWords('en');
  for (const word of 'therefore something everything someone anyone shall doing having making taking coming onto'.split(' ')) {
    assert.ok(english.has(word), `${word} still reaches the builder`);
  }
  assert.ok(english.has('because'), 'and everything it held before is still there');
  assert.equal(frequentWords('xx').size, 0, 'no list means the filter is simply skipped');
});

test('commit refuses a bracketed front and a word card that is a stop-word', () => {
  const target = config().target;
  writeFileSync(queueFile(target), '');
  appendJsonl(queueFile(target), [
    { ts: '2026-09-02T00:00:00Z', project: '~/work/api', source: 'session', words: ['scaffolding'] },
  ]);

  const result = commit([
    { type: 'word', front: 'scaffolding', back: 'andamiaje de pruebas' },
    { type: 'phrase', front: 'roll back [a migration]', back: 'revertir una migración' },
    { type: 'phrase', front: 'ship it (behind a flag)', back: 'lanzarlo tras una bandera' },
    { type: 'word', front: 'the', back: 'artículo determinado' },
    { type: 'word', front: 'Onto', back: 'sobre' },
  ]);

  assert.equal(result.added, 1, 'only the card with nothing wrong with it');
  assert.equal(result.dropped, 4);
  assert.deepEqual(result.cards.map((card) => card.front), ['scaffolding']);
  const log = readFileSync(paths.log, 'utf8');
  assert.match(log, /bracketed front/);
  assert.match(log, /stop-word card/);
});

test('the peek snapshot carries what the filter needs, and never opens the database twice', () => {
  const cfg = config();
  const deck = db.deckId(cfg.native, cfg.target);
  const cards = db.cardsOfDeck(deck);
  assert.ok(cards.length, 'there is a deck to snapshot');

  const unseen = {
    deck_id: deck,
    type: 'phrase',
    front: 'never met this one',
    back: 'ни разу не встречал',
    keywords: [],
    cefr: 'C1',
    created_at: new Date().toISOString(),
  };
  db.tx(() => db.insertCards([unseen], [cardId({ ...unseen, native: cfg.native, target: cfg.target })]));

  db.setStar(cards[0].id, true);
  db.saveState(cards[0].id, deck, { due: new Date().toISOString(), stability: 2, reps: 3, lapses: 7 });
  writeSnapshots(cfg.native, cfg.target, { force: true });

  const rows = readJsonl(peekFile(cfg.target));
  assert.ok(rows.length, 'the snapshot is written');
  for (const key of ['front', 'back', 'cefr', 'starred', 'lapses', 'seen', 'r']) {
    assert.ok(key in rows[0], `the snapshot is missing ${key}`);
  }
  const starred = rows.find((row) => row.front === cards[0].front);
  assert.equal(starred.starred, true, 'the star travels into the snapshot');
  assert.equal(starred.seen, true);
  assert.equal(starred.lapses, 7, 'and so does what makes a leech a leech');
  assert.ok(rows.some((row) => row.seen === false), 'a card never reviewed is offered too');
});

test('the snapshot the hook reads is capped, however big the deck gets', () => {
  const cfg = config();
  const deck = db.deckId(cfg.native, cfg.target);
  const many = [];
  const ids = [];
  for (let index = 0; index < 400; index++) {
    const card = {
      deck_id: deck,
      type: 'phrase',
      front: `bulk front ${index}`,
      back: `объёмный перевод ${index}`,
      keywords: [],
      cefr: ['A1', 'B1', 'B2', 'C1'][index % 4],
      created_at: new Date().toISOString(),
      starred: index % 10 === 0,
    };
    many.push(card);
    ids.push(cardId({ ...card, native: cfg.native, target: cfg.target }));
  }
  db.tx(() => db.insertCards(many, ids));
  const due = new Date().toISOString();
  db.tx(() => {
    for (let index = 0; index < 300; index++) {
      db.saveState(ids[index], deck, { due, stability: 1 + (index % 20), reps: 2, lapses: index % 9 });
    }
  });

  forgetSnapshots();
  writeSnapshots(cfg.native, cfg.target, { force: true });

  const rows = readJsonl(peekFile(cfg.target));
  assert.ok(rows.length <= PEEK_ROWS, `${rows.length} rows is past the cap of ${PEEK_ROWS}`);
  assert.ok(rows.some((row) => row.starred), 'the starred still get in');
  assert.ok(rows.some((row) => row.lapses >= 6), 'and so do the ones that keep being forgotten');
  assert.ok(rows.some((row) => !row.seen), 'and the ones never met');
  assert.ok(readLines(frontsFile(cfg.target)).length <= FRONTS_ROWS, 'the wild-word list is capped too');
});

test('the snapshot is not rebuilt on every single grade', () => {
  const cfg = config();
  forgetSnapshots();
  assert.equal(writeSnapshots(cfg.native, cfg.target), true, 'the first write goes through');
  assert.equal(writeSnapshots(cfg.native, cfg.target), false, 'the second is skipped');
  assert.equal(writeSnapshots(cfg.native, cfg.target, { force: true }), true, 'unless it has to be exact');
  const later = Date.now() + 60_000;
  assert.equal(writeSnapshots(cfg.native, cfg.target, { now: later }), true, 'and the throttle lets go in time');
});

test('a reading is asked for only where the learner cannot read the script', () => {
  assert.equal(readingWanted('ru', 'ka'), true);
  assert.equal(readingWanted('en', 'ja'), true);
  assert.equal(readingWanted('en', 'ru'), true);
  assert.equal(readingWanted('ru', 'en'), false, 'a Latin target is readable from Cyrillic');
  assert.equal(readingWanted('en', 'es'), false);
});

test('an explicit CLAUDE_PLUGIN_DATA always wins', () => {
  assert.equal(resolveData({ CLAUDE_PLUGIN_DATA: '/tmp/somewhere' }, '/anything'), '/tmp/somewhere');
});

test('an installed plugin resolves to the directory Claude Code hands its hooks', () => {
  const root = join(homedir(), '.claude', 'plugins', 'cache', 'loanword', 'loanword', '0.0.1');
  assert.equal(
    resolveData({}, root),
    join(homedir(), '.claude', 'plugins', 'data', 'loanword-loanword'),
    'hooks and skills must land on the same deck',
  );
});

test('the marketplace name, not just the plugin name, decides the directory', () => {
  const root = join(homedir(), '.claude', 'plugins', 'cache', 'acme-tools', 'loanword', '1.2.3');
  assert.equal(resolveData({}, root), join(homedir(), '.claude', 'plugins', 'data', 'loanword-acme-tools'));
});

const fakeHome = (...decks) => {
  const home = temp('loanword-home-');
  const store = join(home, '.claude', 'plugins', 'data');
  for (const name of decks) {
    mkdirSync(join(store, name), { recursive: true });
    writeFileSync(join(store, name, 'cards.jsonl'), '{"front":"a","back":"b"}\n');
  }
  mkdirSync(store, { recursive: true });
  return { home, store };
};

test('a clone with no deck on the machine falls back to the historical directory', () => {
  const { home, store } = fakeHome();
  assert.equal(resolveData({}, '/Users/me/src/loanword', home), join(store, 'loanword'));
});

test('a clone finds the one installed deck instead of showing an empty one', () => {
  const { home, store } = fakeHome('loanword-loanword');
  assert.equal(
    resolveData({}, '/Users/me/src/loanword', home),
    join(store, 'loanword-loanword'),
    'a linked CLI must not report zero cards while a deck sits right there',
  );
});

test('two decks are never guessed between', () => {
  const { home, store } = fakeHome('loanword-loanword', 'loanword-acme');
  assert.equal(
    resolveData({}, '/Users/me/src/loanword', home),
    join(store, 'loanword'),
    'ambiguity falls back rather than picking a side; CLAUDE_PLUGIN_DATA settles it',
  );
  assert.equal(resolveData({ CLAUDE_PLUGIN_DATA: join(store, 'loanword-acme') }, '/x', home), join(store, 'loanword-acme'));
});

test('an install path still wins over anything found on disk', () => {
  const { home, store } = fakeHome('loanword-other');
  const root = join(home, '.claude', 'plugins', 'cache', 'loanword', 'loanword', '0.0.1');
  assert.equal(resolveData({}, root, home), join(store, 'loanword-loanword'));
});

test('a directory without cards is not a deck, and a migrated one is never picked', () => {
  const { store } = fakeHome('loanword-loanword');
  mkdirSync(join(store, 'loanword-empty'), { recursive: true });
  mkdirSync(join(store, 'loanword.migrated-2026-09-01'), { recursive: true });
  writeFileSync(join(store, 'loanword.migrated-2026-09-01', 'cards.jsonl'), '{"front":"a","back":"b"}\n');

  assert.deepEqual(decksOnDisk(store), [join(store, 'loanword-loanword')]);
});

test('a stranded deck is folded in, and not one word of it is lost', () => {
  const legacy = temp('loanword-legacy-');
  const live = temp('loanword-live-');

  writeFileSync(join(legacy, 'cards.jsonl'), '{"front":"откатить","back":"roll back"}\n');
  writeFileSync(join(legacy, 'queue.jsonl'), '{"source":"prompt","text":"перестроить индекс"}\n');
  writeFileSync(join(legacy, 'state.json'), '{"a":{"reps":3},"shared":{"reps":1}}');
  writeFileSync(join(legacy, 'known_words.json'), '{"en":["migration","stale"]}');

  writeFileSync(join(live, 'cards.jsonl'), '{"front":"влить ветку","back":"merge the branch"}\n');
  writeFileSync(join(live, 'state.json'), '{"shared":{"reps":9}}');
  writeFileSync(join(live, 'known_words.json'), '{"en":["stale","throughput"],"de":["Abnahme"]}');

  const adopted = adoptStranded(live, legacy);
  assert.ok(adopted.includes('cards.jsonl') && adopted.includes('queue.jsonl'));

  const fronts = readJsonl(join(live, 'cards.jsonl')).map((card) => card.front);
  assert.deepEqual(fronts.sort(), ['влить ветку', 'откатить'], 'both decks survive the merge');
  assert.equal(readJsonl(join(live, 'queue.jsonl')).length, 1, 'the uncommitted queue comes across too');

  const state = readJson(join(live, 'state.json'), {});
  assert.equal(state.a.reps, 3, 'a schedule only the stranded deck had is kept');
  assert.equal(state.shared.reps, 9, 'on a collision the live schedule wins — it is the more recent review');

  const known = readJson(join(live, 'known_words.json'), {});
  assert.deepEqual(known.en.sort(), ['migration', 'stale', 'throughput'], 'known words are unioned, not replaced');
  assert.deepEqual(known.de, ['Abnahme'], 'a language only the live deck had is untouched');

  assert.equal(existsSync(legacy), false, 'the source is renamed, never deleted');
  assert.equal(readdirSync(dirname(legacy)).some((d) => d.startsWith(`${basename(legacy)}.migrated-`)), true);
});

test('a v0.1 flat known-word list is adopted, not dropped for being the wrong shape', () => {
  const legacy = temp('loanword-legacy-');
  const live = temp('loanword-live-');
  writeFileSync(join(legacy, 'known_words.json'), '["boilerplate","flaky"]');
  writeFileSync(join(live, 'known_words.json'), '{"en":["flaky","stale"]}');

  assert.ok(adoptStranded(live, legacy).includes('known_words.json'));
  const known = readJson(join(live, 'known_words.json'), {});
  assert.deepEqual(known.en.sort(), ['boilerplate', 'flaky', 'stale'], 'retired words are never re-captured');
});

test('adopting twice does not duplicate a card', () => {
  const legacy = temp('loanword-legacy-');
  const live = temp('loanword-live-');
  const card = '{"front":"деплой","back":"deploy"}\n';
  writeFileSync(join(legacy, 'cards.jsonl'), card);
  writeFileSync(join(live, 'cards.jsonl'), card);

  adoptStranded(live, legacy);
  const ids = new Set(readJsonl(join(live, 'cards.jsonl')).map((c) => cardId(c)));
  assert.equal(ids.size, 1, 'the same card twice is one card — ids are content hashes');
});

test('a clone never adopts its own directory', () => {
  const dir = temp('loanword-same-');
  writeFileSync(join(dir, 'cards.jsonl'), '{"front":"a","back":"b"}\n');
  assert.equal(adoptStranded(dir, dir), null);
  assert.equal(readJsonl(join(dir, 'cards.jsonl')).length, 1, 'the deck is not appended to itself');
});

test('adopting is a no-op when there is nothing stranded', () => {
  const live = temp('loanword-live-');
  assert.equal(adoptStranded(live, join(tmpdir(), 'loanword-does-not-exist')), null);
});

test('adoption refuses to guess which directories it is merging', () => {
  assert.throws(() => adoptStranded(), TypeError, 'a defaulted target once migrated a real deck into a test temp dir');
  assert.throws(() => adoptStranded('/tmp/only-one'), TypeError);
});

test('the install-time answers are seeded onto disk for every other context', () => {
  writeFileSync(paths.settings, '{}');
  process.env.CLAUDE_PLUGIN_OPTION_NATIVE_LANG = 'ru';
  process.env.CLAUDE_PLUGIN_OPTION_TARGET_LANG = 'en';

  assert.ok(seedSettings().includes('native'));
  assert.equal(readJson(paths.settings, {}).native, 'ru');

  delete process.env.CLAUDE_PLUGIN_OPTION_NATIVE_LANG;
  delete process.env.CLAUDE_PLUGIN_OPTION_TARGET_LANG;
  assert.equal(config().native, 'ru', 'a shell with no plugin options still reads the right pair');
});

test('an answer changed in /plugin reaches the trainer, and does not fight it', () => {
  writeFileSync(paths.settings, '{}');
  process.env.CLAUDE_PLUGIN_OPTION_NATIVE_LANG = 'ru';
  process.env.CLAUDE_PLUGIN_OPTION_TARGET_LANG = 'en';
  seedSettings();

  saveSettings({ target: 'de' });
  seedSettings();
  assert.equal(config().target, 'de', 'a stale install answer never undoes a fresh UI edit');

  process.env.CLAUDE_PLUGIN_OPTION_TARGET_LANG = 'fr';
  assert.deepEqual(seedSettings(), ['target']);
  assert.equal(config().target, 'fr', 'the last surface touched is the one that wins');

  delete process.env.CLAUDE_PLUGIN_OPTION_NATIVE_LANG;
  delete process.env.CLAUDE_PLUGIN_OPTION_TARGET_LANG;
});

test('seeding never overwrites what the user changed in the trainer', () => {
  writeFileSync(paths.settings, JSON.stringify({ native: 'uk' }));
  process.env.CLAUDE_PLUGIN_OPTION_NATIVE_LANG = 'ru';
  seedSettings();
  assert.equal(readJson(paths.settings, {}).native, 'uk', 'the Settings screen is the last word');
  delete process.env.CLAUDE_PLUGIN_OPTION_NATIVE_LANG;
});

test('mastery runs from nothing seen to three weeks of stability', () => {
  assert.equal(masteryOf(null), 0, 'a card never reviewed is at zero, not NaN');
  assert.equal(masteryOf({ stability: 0 }), 0);
  assert.equal(masteryOf({ stability: 10.5 }), 0.5);
  assert.equal(masteryOf({ stability: 21 }), 1);
  assert.equal(masteryOf({ stability: 900 }), 1, 'mastery is capped, not unbounded');
  assert.equal(masteryOf({ stability: -5 }), 0, 'a corrupted negative stability cannot go below zero');
});

test('learned is exactly full mastery', () => {
  assert.equal(isLearned({ stability: 20.9 }), false);
  assert.equal(isLearned({ stability: 21 }), true);
  assert.equal(isLearned(undefined), false);
});

test('bucket stats keep every bucket, including the empty ones', () => {
  const cards = [
    { id: 'a', category: 'engineering' },
    { id: 'b', category: 'engineering' },
    { id: 'c', category: 'process' },
  ];
  const state = new Map([['a', { stability: 21 }], ['b', { stability: 0 }]]);
  const rows = bucketStats(['engineering', 'process', 'phrasing'], cards, state, (card) => card.category);

  assert.deepEqual(rows.map((row) => row.key), ['engineering', 'process', 'phrasing']);
  assert.deepEqual(rows[0], { key: 'engineering', total: 2, seen: 2, learned: 1, mastery: 0.5 });
  assert.deepEqual(rows[2], { key: 'phrasing', total: 0, seen: 0, learned: 0, mastery: 0 }, 'no division by zero');
  assert.equal(rows[1].seen, 0, 'a card with no schedule counts as unseen');
});

test('the calendar key takes a date, an ISO string, or nothing at all', () => {
  assert.equal(db.localDay(new Date('2026-08-19T09:19:22')), '2026-08-19');
  assert.equal(db.localDay('2026-08-19T09:19:22.494'), '2026-08-19', 'card timestamps arrive as strings');
  assert.equal(db.localDay(''), '', 'an absent timestamp is blank, not "Invalid Date"');
  assert.equal(db.localDay('not a date'), '');
  assert.match(db.localDay(), /^\d{4}-\d{2}-\d{2}$/);
});

test('a build that produced no cards leaves the queue untouched', () => {
  writeFileSync(paths.cards, '');
  writeFileSync(paths.known, '{}');
  const queue = queueFile(config().target);
  writeFileSync(queue, '');
  appendJsonl(queue, [{ ts: '2026-09-01T00:00:00Z', source: 'session', words: ['unbuilt', 'unclaimed'] }]);

  const result = commit([]);
  assert.equal(result.added, 0);
  assert.equal(result.queueCleared, 0);
  assert.deepEqual(result.cards, []);
  assert.equal(readJsonl(queue).length, 1, 'the material is still there to retry');
  assert.equal(knownWords('en').has('unbuilt'), false, 'nothing is retired unread');
});

test('a retired wording never comes back, however the builder rephrases it', () => {
  wipeDeck();
  writeFileSync(paths.queue, '');
  db.retire('откатить миграцию');

  const { cards, added } = commit([
    { front: 'откатить миграцию', back: 'roll back the migration' },
    { front: '  Откатить   Миграцию  ', back: 'revert the migration' },
    { front: 'перестроить индекс', back: 'rebuild the index' },
  ]);

  assert.equal(added, 1, 'case and spacing are not a way back in');
  assert.deepEqual(cards.map((card) => card.back), ['перестроить индекс'], 'the survivor is the one never retired');
});

test('retiring compares the wording a human would, not the bytes', () => {
  assert.equal(retireKey('  Откатить   Миграцию '), 'откатить миграцию');
  assert.equal(retireKey('Roll Back'), retireKey('roll  back'));
  assert.equal(retireKey(null), '');
});

test('nothing retired means nothing filtered', () => {
  wipeDeck();
  writeFileSync(paths.queue, '');
  assert.equal(commit([{ front: 'откатить миграцию', back: 'roll back the migration' }]).added, 1);
});

test('every card faces target-first, whichever way it was written', () => {
  const pair = { native: 'ru', target: 'en' };
  const flipped = facing({ ...pair, front: 'откатить миграцию', back: 'roll back the migration' });
  assert.equal(flipped.front, 'roll back the migration');
  assert.equal(flipped.back, 'откатить миграцию');

  const already = facing({ ...pair, front: 'flaky', back: 'нестабильный, плавающий' });
  assert.equal(already.front, 'flaky', 'a card already facing the right way is untouched');
  assert.equal(already.back, 'нестабильный, плавающий');
});

test('the side carrying more of the native alphabet is the native side', () => {
  const pair = { native: 'ru', target: 'en' };
  const front = (card) => facing({ ...pair, ...card }).front;

  assert.equal(front({ front: 'режим', back: 'mode' }), 'mode');
  assert.equal(front({ front: 'поправить', back: 'fix' }), 'fix');

  assert.equal(
    front({ front: 'мы считаем PNL от swap а не transfer', back: 'we calculate PnL from swaps, not transfers' }),
    'we calculate PnL from swaps, not transfers',
  );

  assert.equal(front({ front: 'LP burned и LP locked', back: 'Liquidity removed from the pool' }), 'Liquidity removed from the pool');
});

test('a short pair still flips — one recognisable side is enough', () => {
  const pair = { native: 'ru', target: 'en' };

  assert.equal(facing({ ...pair, front: 'поправить', back: 'fix' }).front, 'fix');

  assert.equal(facing({ ...pair, front: 'конфиг', back: 'config (configuration)' }).front, 'config (configuration)');

  assert.equal(
    facing({ ...pair, front: 'мы считаем PNL от swap', back: 'we calculate PnL from swaps, not transfers' }).front,
    'we calculate PnL from swaps, not transfers',
  );
});

test('a correctly faced short card is not flipped back', () => {
  const pair = { native: 'ru', target: 'en' };
  assert.equal(facing({ ...pair, front: 'recap', back: 'краткое резюме' }).front, 'recap');
  assert.equal(facing({ ...pair, front: 'flaky', back: 'нестабильный, плавающий' }).front, 'flaky');
});

test('a card the detector cannot place is left exactly as it was', () => {
  const pair = { native: 'ru', target: 'en' };
  const both = { ...pair, front: 'CI', back: 'CD' };
  assert.deepEqual(facing(both), both, 'guessing here would flip cards at random');
  assert.deepEqual(facing({ native: 'en', target: 'en', front: 'a', back: 'b' }), { native: 'en', target: 'en', front: 'a', back: 'b' });
});

test('flipping a card does not cost it its schedule', () => {
  writeFileSync(paths.queue, '');
  const stored = { type: 'phrase', front: 'откатить миграцию', back: 'roll back the migration', native: 'ru', target: 'en' };
  seedDeck([stored]);

  const [card] = loadCards();
  assert.equal(card.front, 'roll back the migration', 'shown target-first');
  assert.equal(card.id, cardId(stored), 'the id still comes from the stored wording — FSRS keys on it');
});

test('the whole deck ends up with its backs in one language', () => {
  writeFileSync(paths.queue, '');
  seedDeck([
    { type: 'phrase', front: 'откатить миграцию', back: 'roll back the migration', native: 'ru', target: 'en' },
    { type: 'word', front: 'flaky', back: 'нестабильный, плавающий', native: 'ru', target: 'en' },
    { type: 'phrase', front: 'попробуй ещё раз', back: 'try again', native: 'ru', target: 'en' },
  ]);

  const backs = loadCards().map((card) => card.back);
  assert.equal(
    backs.every((back) => isLanguage(back, 'ru', 'en')),
    true,
    'a Learn option can never be offered in the language of the answer',
  );
});

test('a word card retires its lemma and its keywords', () => {
  assert.deepEqual(
    cardWords({ type: 'word', front: 'Bottleneck', keywords: ['throughput'] }).sort(),
    ['bottleneck', 'throughput'],
  );
});

test('a phrase card retires only its keywords — its front is the native side', () => {
  assert.deepEqual(cardWords({ type: 'phrase', front: 'roll back the migration', keywords: ['Roll Back'] }), ['roll back']);
});

test('a card with nothing to retire yields nothing', () => {
  assert.deepEqual(cardWords({ type: 'phrase', front: 'x' }), []);
  assert.deepEqual(cardWords({ type: 'word', front: 'x', keywords: [null, 7] }), ['x']);
});

test('a reply entry that is not a card is dropped, not stamped', () => {
  wipeDeck();
  writeFileSync(paths.queue, '');
  const { added, cards } = commit([
    null,
    'not an object',
    { front: '', back: 'no front' },
    { front: 'no back', back: '  ' },
    { front: 'откатить', back: 'roll back' },
  ]);
  assert.equal(added, 1);
  assert.equal(cards[0].front, 'roll back', 'commit faces the card before it is written');
  assert.equal(loadCards()[0].front, 'roll back', 'the deck reads target-first');
});


test('where a card came from is cut at a sentence, never mid-word', () => {
  const pair = { native: 'en', target: 'ka' };
  const first = 'We need to roll back the migration before the index finishes rebuilding, because the deploy is blocked and the on-call engineer is waiting for a green build.';
  const second = 'Then review all the logic in the payments module, remove duplicated or unnecessary code, and make sure every exported function has a comment that says what it returns.';
  const text = `${first} ${second}`;
  assert.ok(text.length > 300 && text.length < 400, `fixture is ${text.length} characters`);
  writeFileSync(queueFile('ka'), '');
  appendJsonl(queueFile('ka'), [{ ts: '2026-09-03T00:00:00Z', project: '~/work/pay', source: 'prompt', text }]);
  const { cards, added } = commit([{ n: 0, type: 'phrase', front: 'დუბლირებული კოდი', back: 'duplicated code' }], pair);
  assert.equal(added, 1);
  assert.equal(cards[0].source, first);
  assert.ok(cards[0].source.length <= 300);
  assert.equal(cards[0].project, '~/work/pay');
});

test('commit refuses a definition where a translation was asked for', () => {
  const pair = { native: 'en', target: 'ka' };
  writeFileSync(queueFile('ka'), '');
  const before = readFileSync(paths.log, 'utf8').length;
  const { added, dropped } = commit(
    [
      { front: 'მიმოხილვა', back: 'a look over something written' },
      { front: 'მიმოხილვა', back: 'review' },
    ],
    pair,
  );
  assert.equal(added, 1);
  assert.equal(dropped, 1);
  assert.match(readFileSync(paths.log, 'utf8').slice(before), /definition/);
});

test("keywords in the learner's language are dropped from a Georgian card", () => {
  const pair = { native: 'en', target: 'ka' };
  writeFileSync(queueFile('ka'), '');
  const { cards } = commit(
    [{ front: 'გადამოწმება', back: 'verification', keywords: ['validation', 'მონაცემი', 'check'] }],
    pair,
  );
  assert.deepEqual(cards[0].keywords, ['მონაცემი']);
});

test('a card in the wrong language is refused when the scripts can tell', () => {
  const pair = { native: 'en', target: 'ka' };
  writeFileSync(queueFile('ka'), '');
  const { added, dropped } = commit([{ front: 'deployment', back: 'განლაგება' }], pair);
  assert.equal(added, 1, 'a swapped card is faced the right way round, not dropped');
  assert.equal(dropped, 0);
  const swapped = commit([{ front: 'duplicated', back: 'code' }], pair);
  assert.equal(swapped.added, 0);
  assert.equal(swapped.dropped, 1, 'two English sides on a Georgian deck cannot be faced');
});

test('a topic is normalised onto the card, and nonsense becomes none', () => {
  assert.equal(normalizeTopic('  Code Review! '), 'code review');
  assert.equal(normalizeTopic('a'.repeat(40)).length, 24);
  assert.equal(normalizeTopic(42), '');
  assert.equal(normalizeTopic(null), '');
  assert.equal(normalizeTopic('renting-a-flat'), 'renting-a-flat');
  const pair = { native: 'en', target: 'ka' };
  writeFileSync(queueFile('ka'), '');
  const { cards } = commit([{ front: 'სტენდაპი', back: 'standup', topic: ' Daily Standup ' }], pair);
  assert.equal(cards[0].topic, 'daily standup');
  assert.equal(cardsForPair(pair).find((card) => card.front === 'სტენდაპი').topic, 'daily standup', 'and it is stored');
});

test('every model call is logged, and the totals add up', () => {
  rmSync(paths.usage, { force: true });
  assert.deepEqual(usageTotals(), { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, sent: 0, output: 0, cost: 0, byModel: {} });
  recordUsage({ kind: 'lexicographer', model: 'sonnet', input: 273, output: 200, cost: 0.0123 });
  recordUsage({ kind: 'repair', model: 'sonnet', input: 100, cacheRead: 50, output: 20, cost: 0.001 });
  recordUsage({ kind: 'filer', model: 'haiku', input: 500, output: 40, cost: 0.0005 });
  const totals = usageTotals();
  assert.equal(totals.calls, 3);
  assert.equal(totals.input, 873);
  assert.equal(totals.cacheRead, 50);
  assert.equal(totals.output, 260);
  assert.equal(totals.cost, 0.0138);
  assert.equal(totals.sent, 923, 'what was sent is the prompt plus everything read from or written to the cache');
  assert.deepEqual(totals.byModel.haiku, { calls: 1, sent: 500, output: 40, cost: 0.0005 });
  assert.equal(totals.byModel.sonnet.sent, 423);
  assert.equal(totals.byModel.sonnet.calls, 2);
  const lines = readJsonl(paths.usage);
  assert.ok(lines.every((line) => typeof line.ts === 'string'));
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  assert.equal(usageTotals(tomorrow).calls, 0, 'since narrows the window');
  assert.equal(usageTotals(lines[0].ts.slice(0, 10)).calls, 3);
  appendFileSync(paths.usage, `${JSON.stringify({ ts: '2020-01-01T00:00:00Z', model: 'opus', input: 9_000_000, output: 9_000_000, cost: 500 })}\n`);
  const windows = usageWindows();
  assert.equal(windows.d1.calls, 3, 'today only');
  assert.equal(windows.d7.calls, 3);
  assert.equal(windows.d30.calls, 3, 'a call from years ago is out of every window, so the panel never shows a frightening lifetime total');
  assert.equal(usageTotals().calls, 4, 'the file still holds it');
});

test('a batch is dropped from the queue by identity, leaving the others', () => {
  const file = queueFile('zu');
  writeFileSync(file, '');
  const rows = [
    { ts: '2026-09-01T00:00:00Z', source: 'prompt', text: 'one' },
    { ts: '2026-09-01T00:00:01Z', source: 'session', words: ['two', 'three'] },
    { ts: '2026-09-01T00:00:02Z', source: 'prompt', text: 'four' },
  ];
  appendJsonl(file, rows);
  assert.equal(dropFromQueue(file, [rows[0], { ...rows[1], n: 7 }]), 2);
  assert.deepEqual(readJsonl(file), [rows[2]]);
  assert.equal(dropFromQueue(file, [rows[0]]), 0, 'a record already gone is not counted twice');
  assert.equal(dropFromQueue(queueFile('zz'), rows), 0, 'no file, nothing to drop');
});

test('commit with a batch consumes exactly those records, even when no card came out of them', () => {
  const pair = { native: 'en', target: 'ka' };
  const file = queueFile('ka');
  writeFileSync(file, '');
  const rows = [
    { ts: '2026-09-02T00:00:00Z', project: '~/one', source: 'prompt', text: 'first record' },
    { ts: '2026-09-02T00:00:01Z', project: '~/two', source: 'session', words: ['unread'] },
    { ts: '2026-09-02T00:00:02Z', project: '~/three', source: 'prompt', text: 'third record' },
  ];
  appendJsonl(file, rows);
  const batch = [{ ...rows[0], n: 0 }, { ...rows[2], n: 1 }];
  const out = commit([{ n: 1, front: 'მესამე', back: 'third' }], { ...pair, records: batch });
  assert.equal(out.added, 1);
  assert.equal(out.queueCleared, 2);
  assert.equal(out.cards[0].project, '~/three', 'n indexes the batch, not the file');
  assert.deepEqual(readJsonl(file), [rows[1]], 'the record nobody read stays');
  assert.equal(knownWords('ka').has('unread'), false);

  const empty = commit([], { ...pair, records: [{ ...rows[1], n: 0 }] });
  assert.equal(empty.added, 0);
  assert.equal(empty.queueCleared, 1);
  assert.deepEqual(readJsonl(file), [], 'a batch that produced nothing is still consumed');
  assert.ok(knownWords('ka').has('unread'), 'and its words are remembered as seen');
});

test.after(() => {
  for (const dir of [DATA, ...scratch]) rmSync(dir, { recursive: true, force: true });
  for (const dir of scratch) {
    for (const moved of [`${dir}.migrated`, ...glob(dir)]) rmSync(moved, { recursive: true, force: true });
  }
});

function glob(dir) {
  const base = dir.slice(dir.lastIndexOf('/') + 1);
  try {
    return readdirSync(tmpdir())
      .filter((name) => name.startsWith(`${base}.migrated`))
      .map((name) => join(tmpdir(), name));
  } catch {
    return [];
  }
}

test('the side a card faces is never guessed between two languages in one script', () => {
  const pair = { native: 'en', target: 'es' };
  for (const [front, back] of [
    ['para diferentes tamaños', 'for different sizes'],
    ['ponerse al día', 'to catch up'],
    ['en el encabezado del menú', 'in the menu header'],
    ['sesión', 'a session; a lesson'],
    ['statistics', 'estadísticas'],
  ]) {
    const out = facing({ front, back, ...pair });
    assert.equal(out.front, front, `${front} kept its side`);
    assert.equal(out.back, back);
  }
});

test('a native side that landed on the front is still turned round when the scripts differ', () => {
  const pair = { native: 'ru', target: 'ka' };
  const right = facing({ front: 'გამარჯობა', back: 'привет', ...pair });
  assert.equal(right.front, 'გამარჯობა', 'a card that is already right is left alone');

  const wrong = facing({ front: 'привет', back: 'გამარჯობა', ...pair });
  assert.equal(wrong.front, 'გამარჯობა', 'and one written backwards is put right');
  assert.equal(wrong.back, 'привет');
});

test('a copied card never wears the phrase it was copied from as its front', () => {
  const record = { phrase: 'statistics', phrase_lang: 'en' };
  const fixed = sidedByRecord({ front: 'statistics', back: 'estadísticas' }, record, 'es');
  assert.equal(fixed.front, 'estadísticas', 'the front is the language being learned');
  assert.equal(fixed.back, 'statistics');

  const untouched = sidedByRecord({ front: 'estadísticas', back: 'statistics' }, record, 'es');
  assert.equal(untouched.front, 'estadísticas', 'a card written correctly is left as it is');

  const inTarget = sidedByRecord({ front: 'sesión', back: 'a session' }, { phrase: 'sesión', phrase_lang: 'es' }, 'es');
  assert.equal(inTarget.front, 'sesión', 'a phrase already in the target language may be the front');

  assert.equal(sidedByRecord({ front: 'x', back: 'y' }, null, 'es').front, 'x');
  assert.equal(sidedByRecord({ front: 'x', back: 'y' }, { phrase: '  ' }, 'es').front, 'x');
});

test('the language you write in can never also be the one you are learning', () => {
  const before = config();
  assert.throws(() => saveSettings({ target: before.native }), SamePairError);
  assert.throws(() => saveSettings({ native: before.target }), SamePairError, 'either direction is refused');
  assert.throws(() => saveSettings({ native: 'fi', target: 'fi' }), SamePairError);
  assert.equal(config().native, before.native, 'and nothing is written when it is refused');
  assert.equal(config().target, before.target);

  const saved = saveSettings({ native: 'ru', target: 'sv' });
  assert.equal(saved.native, 'ru');
  assert.equal(saved.target, 'sv');
  saveSettings({ native: before.native, target: before.target });
});

test('the same word is the same word in the language it is written in', () => {
  assert.equal(sameWord('code review', 'code reviews', 'en'), true);
  assert.equal(sameWord('duplicate code', 'duplicated code', 'en'), true);
  assert.equal(sameWord('program', 'progress', 'en'), false, 'a stemmer knows what a prefix cannot');
  assert.equal(sameWord('программа', 'программы', 'ru'), true);
  assert.equal(sameWord('программа', 'программист', 'ru'), false);
  assert.equal(sameWord('roll back', 'roll back the migration', 'en'), false, 'a longer phrase is its own card');
  assert.equal(sameWord('', 'anything', 'en'), false);
});

test('a word the deck already teaches never gets a second card, whatever its meaning says', () => {
  const pair = { native: 'en', target: 'de' };
  const first = commit(
    [{ front: 'duplizierter Code', back: 'duplicated code', example: 'Der duplizierter Code fiel auf.' }],
    pair,
  );
  assert.equal(first.added, 1);

  const again = commit(
    [
      { front: 'duplizierter Code', back: 'duplicate code' },
      { front: 'doppelter Code', back: 'duplicate code' },
    ],
    pair,
  );
  assert.equal(again.added, 1, 'the second card for the same word is refused, the other wording is judged on its meaning');
  assert.equal(again.dropped, 1);
  assert.equal(again.cards[0].front, 'doppelter Code');

  const fronts = cardsForPair(pair).map((card) => card.front).sort();
  assert.deepEqual(fronts, ['doppelter Code', 'duplizierter Code']);
});

test('one front twice inside a single batch lands once', () => {
  const pair = { native: 'ru', target: 'sq' };
  const out = commit(
    [
      { front: 'kthej prapa', back: 'откатить' },
      { front: 'kthej prapa', back: 'вернуть назад' },
    ],
    pair,
  );
  assert.equal(out.added, 1);
  assert.equal(cardsForPair(pair).length, 1);
});

test('a letter card is exempt from the one-front rule, because an alphabet repeats itself', () => {
  const pair = { native: 'ru', target: 'hy' };
  const out = commit(
    [
      { front: 'ա', back: 'a', type: 'letter' },
      { front: 'ա', back: 'ah', type: 'letter' },
    ],
    pair,
  );
  assert.ok(out.added >= 1, 'letters are not judged as words');
});

test('a card keeps the form it was met in, the clause it was met in, and its pronunciation', () => {
  const pair = { native: 'ru', target: 'en' };
  const record = {
    ts: '2026-09-04T09:00:00.000Z',
    source: 'prompt',
    lang: 'ru',
    project: '~/work/api',
    text: 'мы уже откатили миграцию, стейджинг лежал',
  };
  const out = commit(
    [
      {
        n: 0,
        type: 'phrase',
        front: 'roll back a migration',
        form: 'откатили',
        context: 'мы уже откатили миграцию',
        back: 'откатить миграцию',
        example: 'We roll back a migration before the index finishes.',
        ipa: 'ɹoʊl bæk',
        cefr: 'B1',
      },
    ],
    { ...pair, records: [record] },
  );
  assert.equal(out.added, 1);
  const card = out.cards[0];
  assert.equal(card.form, 'откатили');
  assert.equal(card.ipa, 'ɹoʊl bæk');
  assert.equal(card.source, 'мы уже откатили миграцию', 'the clause becomes “where it came from”, not the whole record');
});

test('a rewritten clause, a form nobody met and a pronunciation that is not IPA are dropped, not repaired', () => {
  const pair = { native: 'ru', target: 'en' };
  const record = { ts: '2026-09-04T09:30:00.000Z', source: 'prompt', lang: 'ru', text: 'давай задеплоим это на прод' };
  const out = commit(
    [
      {
        n: 0,
        type: 'phrase',
        front: 'deploy to production',
        form: 'rolled back',
        context: 'We deploy tonight',
        back: 'выкатить на прод',
        example: 'We deploy to production every Friday afternoon.',
        ipa: '/dɪˈplɔɪ/',
      },
    ],
    { ...pair, records: [record] },
  );
  assert.equal(out.added, 1, 'the card itself is sound');
  const card = out.cards[0];
  assert.equal(card.form, '', 'a form that is not in its context is no form');
  assert.equal(card.ipa, '', 'slashes are not IPA');
  assert.equal(card.source, 'давай задеплоим это на прод', 'and the record falls back to being the provenance');
});

test('an English word card is levelled by the shipped list, a phrase by the builder', () => {
  const pair = { native: 'ru', target: 'en' };
  const out = commit(
    [
      { front: 'duplicate', back: 'дубликат', type: 'word', cefr: 'A1' },
      { front: 'roll back a build', back: 'откатить сборку', type: 'phrase', cefr: 'A1' },
    ],
    pair,
  );
  assert.equal(out.added, 2);
  const byFront = new Map(out.cards.map((card) => [card.front, card]));
  assert.equal(byFront.get('duplicate').cefr, 'B2', 'the graded list outranks the guess');
  assert.equal(byFront.get('roll back a build').cefr, 'A1', 'a phrase is not in the list and keeps its label');
});

test('the trainer writes its settings back into the plugin install dialog', () => {
  const dir = mkdtempSync(join(tmpdir(), 'loanword-cc-'));
  const file = join(dir, 'settings.json');
  writeFileSync(
    file,
    JSON.stringify({
      enabledPlugins: { 'loanword@shop': true },
      pluginConfigs: { 'loanword@shop': { options: { native_lang: 'ru', target_lang: 'en' } } },
    }),
  );

  const cfg = { ...config(), native: 'en', target: 'es', dailyLimit: 30, peek: 'on', peekPick: ['starred', 'B1'] };

  const data = process.env.CLAUDE_PLUGIN_DATA;
  assert.equal(mirrorPluginConfig(cfg, file), null, 'an overridden data directory is not the deck the dialog installed');

  delete process.env.CLAUDE_PLUGIN_DATA;
  assert.equal(mirrorPluginConfig(cfg, file), 'loanword@shop');
  const written = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(written.pluginConfigs['loanword@shop'].options, {
    native_lang: 'en',
    target_lang: 'es',
    mode: cfg.mode,
    daily_limit: 30,
    auto_build: cfg.autoBuild,
    level: cfg.level,
    peek: true,
    peek_pick: 'starred,B1',
    peek_every: cfg.peekEvery,
    ticker_every: cfg.tickerEvery,
  });
  assert.deepEqual(written.enabledPlugins, { 'loanword@shop': true }, 'nothing else in the file moves');
  assert.equal(mirrorPluginConfig(cfg, file), null, 'an unchanged dialog is not rewritten');

  writeFileSync(file, JSON.stringify({ enabledPlugins: { 'ponytail@ponytail': true } }));
  assert.equal(mirrorPluginConfig(cfg, file), null, 'a settings file without the plugin is left alone');

  process.env.CLAUDE_PLUGIN_DATA = data;
  rmSync(dir, { recursive: true, force: true });
});
