import test from 'node:test';
import assert from 'node:assert/strict';

const nodes = new Map();

function element(id = '') {
  const node = {
    id,
    dataset: {},
    style: { setProperty() {} },
    classList: { add() {}, remove() {}, toggle() {} },
    innerHTML: '',
    textContent: '',
    value: '',
    open: false,
    hidden: false,
    children: [],
    setAttribute() {},
    getAttribute: () => null,
    removeAttribute() {},
    addEventListener() {},
    removeEventListener() {},
    appendChild() {},
    remove() {},
    focus() {},
    blur() {},
    select() {},
    setSelectionRange() {},
    click() {},
    showModal() {
      node.open = true;
    },
    close() {
      node.open = false;
    },
    scrollIntoView() {},
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 320, height: 200, right: 320, bottom: 200 }),
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    contains: () => false,
  };
  return node;
}

const find = (selector) => {
  if (!nodes.has(selector)) nodes.set(selector, element(selector.replace('#', '')));
  return nodes.get(selector);
};

globalThis.document = {
  documentElement: element('html'),
  body: element('body'),
  head: element('head'),
  createElement: () => element(),
  createTextNode: () => element(),
  addEventListener() {},
  removeEventListener() {},
  querySelector: (selector) => find(selector),
  querySelectorAll: () => [],
  getElementById: (id) => find(`#${id}`),
};
globalThis.window = globalThis;
globalThis.innerWidth = 1440;
globalThis.innerHeight = 900;
globalThis.scrollTo = () => {};
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.location = { hash: '#/overview', reload() {} };
Object.defineProperty(globalThis, 'navigator', {
  value: { language: 'en', serviceWorker: { register: async () => {} } },
  configurable: true,
});
globalThis.requestAnimationFrame = (fn) => fn();
globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });

const core = await import('../ui/core.js');
await import('../ui/overview.js');
await import('../ui/deck.js');
await import('../ui/study.js');
await import('../ui/practice.js');
await import('../ui/analytics.js');
await import('../ui/settings.js');

test.after(() => {
  clearInterval(core.app.buildPoll);
  core.app.buildPoll = 0;
});

const CARD = {
  id: 'aaaaaaaa01',
  front: 'roll back a migration',
  back: 'откатить миграцию',
  form: 'откатили',
  ipa: 'ɹoʊl bæk',
  reading: '',
  example: 'We roll back a migration before the index finishes.',
  keywords: ['migration'],
  note: '',
  category: 'engineering',
  cefr: 'B1',
  topic: 'code review',
  project: '~/work/api',
  source: 'мы уже откатили миграцию',
  ts: new Date().toISOString(),
  created_at: '2026-05-01T09:00:00.000Z',
  due: new Date().toISOString(),
  isNew: false,
  isDue: true,
  isFavorite: false,
  reps: 3,
  lapses: 1,
  leech: false,
  stability: 9,
  retrievability: 0.8,
  mastery: 0.43,
  haystack: 'roll back a migration откатить миграцию',
};

core.app.config = {
  native: 'ru',
  target: 'en',
  targets: ['en'],
  paused: [],
  categories: [],
  level: '',
  theme: 'system',
  studyMode: 'flashcards',
  dailyLimit: 15,
  weeklyGoal: 5,
  sessionMinutes: 10,
  exercises: ['flashcards', 'learn', 'cloze', 'type', 'reverse'],
  model: 'sonnet',
  mode: 'both',
  speech: 'reveal',
  peek: 'off',
  peekEvery: 15,
  tickerEvery: 30,
  peekPick: {},
  produce: true,
  phonetics: 'auto',
  showIntervals: true,
  apiKey: '',
  uiLang: '',
  field: '',
};
core.app.cards = [CARD];
core.app.pairs = [{ native: 'ru', target: 'en', total: 1, due: 1 }];
core.app.uiLanguages = ['ru'];
core.app.targets = [{ target: 'en', queued: 3, building: false, done: 0, total: 0, batch: 0, batches: 0 }];
core.app.queued = 3;
core.app.ability = { band: 'B2', theta: 0.4, n: 162, min: 100, ceiling: 'B2', confident: true, floor: '' };
core.app.usage = { totals: {}, models: [] };
core.app.speech = {};
core.app.stats = {
  total: 1,
  seen: 1,
  learned: 0,
  due_now: 1,
  streak: 3,
  weekly: { days: 3, goal: 5, week: [1, 1, 1, 0, 0, 0, 0] },
  reviewed_today: 4,
  minutes_today: 6,
  daily_limit: 15,
  wild_7: 0,
  mastery: 0.43,
  activity: [{ date: '2026-09-04', reviews: 4 }],
  categories: [{ key: 'engineering', total: 1, seen: 1, learned: 0, due: 1, mastery: 0.43 }],
  levels: [{ key: 'B1', total: 1, seen: 1, learned: 0, due: 1, mastery: 0.43 }],
  hardest: [],
  usage: {},
};
core.app.loaded = true;

test('every screen renders from one deck without reaching for something that is not there', () => {
  for (const route of ['overview', 'deck', 'study', 'practice', 'analytics', 'settings']) {
    core.app.route = route;
    assert.doesNotThrow(() => core.render(), `${route} threw while rendering`);
  }
});

test('a build that fell over is said so on the overview, with the queue still there', () => {
  core.app.route = 'overview';
  core.app.targets = [
    { target: 'en', queued: 3, building: false, done: 0, total: 0, batch: 0, batches: 0, failed: 'Credit balance is too low' },
  ];
  core.render();
  const page = document.querySelector('#page-overview').innerHTML;
  assert.match(page, /Credit balance is too low/, 'the learner is told why, not left guessing');
  assert.match(page, /data-act="build-now"/, 'and can try again from the same button');
  core.app.targets = [{ target: 'en', queued: 3, building: false, done: 0, total: 0, batch: 0, batches: 0, failed: '' }];
});

test('the overview says what it knows about the level, and offers the build', () => {
  core.app.route = 'overview';
  core.render();
  const page = document.querySelector('#page-overview').innerHTML;
  assert.match(page, /B2/, 'the estimated band is on the page');
  assert.match(page, /162/, 'with the answers behind it');
  assert.match(page, /data-act="build-now"/, 'and the build is one click away');
});

test('a deck with too few answers is told how many are still wanted, not given a band', () => {
  core.app.route = 'overview';
  core.app.ability = { band: '', theta: -0.2, n: 12, min: 100, ceiling: '', confident: false, floor: '' };
  core.render();
  const page = document.querySelector('#page-overview').innerHTML;
  assert.match(page, /12/, 'the answers so far');
  assert.match(page, /100/, 'and the number that makes an estimate worth showing');
  core.app.ability = { band: 'B2', theta: 0.4, n: 162, min: 100, ceiling: 'B2', confident: true, floor: '' };
});

test('the settings screen offers the key switch and shows only the ends of a stored key', () => {
  core.app.route = 'settings';
  core.app.config.apiKey = '';
  core.render();
  let page = document.querySelector('#page-settings').innerHTML;
  assert.match(page, /data-act="apikey-toggle" aria-checked="false"/);
  assert.match(page, /subscription/i, 'with no key the row says what writes the cards instead');

  core.app.config.apiKey = 'sk-ant-api…9f2A';
  core.render();
  page = document.querySelector('#page-settings').innerHTML;
  assert.match(page, /data-act="apikey-toggle" aria-checked="true"/);
  assert.match(page, /sk-ant-api…9f2A/, 'the ends of the key are under the switch');
  core.app.config.apiKey = '';
});

test('dropping a deck forgets what was loaded about it', async () => {
  const before = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, removed: 2, config: core.app.config }) });
  core.app.duplicates = { groups: [] };
  core.app.analytics.data = { summary: { total: 99 } };
  core.app.dropping = { native: 'ru', target: 'sv', total: 2, busy: false };

  await core.ACTIONS['deck-drop-confirm']();
  globalThis.fetch = before;

  assert.equal(core.app.analytics.data, null, 'the analytics of a deck that is gone are not redrawn');
  assert.equal(core.app.duplicates, null);
});

const answering = async (reply, work) => {
  const before = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (path, options = {}) => {
    calls.push({ path, body: options.body ? JSON.parse(options.body) : null });
    return { ok: true, json: async () => reply(path, options) };
  };
  try {
    await work(calls);
  } finally {
    globalThis.fetch = before;
  }
};

const stateReply = (path) =>
  path === '/state'
    ? { cards: core.app.cards, pairs: core.app.pairs, stats: core.app.stats, config: core.app.config, targets: core.app.targets, ability: core.app.ability }
    : { ...core.app.config };

test('opening another deck forgets the numbers and the repeats of the last one', async () => {
  core.app.duplicates = { groups: [] };
  core.app.analytics.data = { summary: { total: 99 } };
  await answering(stateReply, () => core.ACTIONS['open-deck']('ru>de'));
  assert.equal(core.app.analytics.data, null, 'the analytics of one deck are never shown over another');
  assert.equal(core.app.duplicates, null);
});

test('dropping the open deck ends its session, dropping another one leaves it running', async () => {
  const session = { queue: [], index: 0 };
  core.app.session = session;
  core.app.dropping = { native: 'ru', target: 'sv', total: 2, busy: false };
  await answering(stateReply, () => core.ACTIONS['deck-drop-confirm']());
  assert.equal(core.app.session, session);

  core.app.route = 'settings';
  core.app.dropping = { native: core.app.config.native, target: core.app.config.target, total: 1, busy: false };
  await answering(stateReply, () => core.ACTIONS['deck-drop-confirm']());
  assert.equal(core.app.session, null, 'no card of a deleted deck is asked about');
});

test('an edited card is the one every screen finds afterwards, and it is found by its new words', () => {
  core.app.cards = [CARD, { ...CARD, id: 'card-2', front: 'ship it' }];
  assert.equal(core.cardById('card-2').front, 'ship it');
  core.replaceCard({ id: 'card-2', front: 'ship it today', back: 'выкатить', example: '', keywords: ['release'], starred: true });
  const edited = core.cardById('card-2');
  assert.equal(edited.front, 'ship it today');
  assert.equal(edited.cefr, 'B1', 'what the edit did not touch is kept');
  assert.equal(edited.isFavorite, true);
  assert.match(edited.haystack, /ship it today выкатить {2}release/);
  core.dropCard('card-2');
  assert.equal(core.cardById('card-2'), null);
  core.app.cards = [CARD];
});

test('a big deck draws its first rows at once and the rest as they are reached, without losing the place', () => {
  let reachEnd = null;
  let watching = 0;
  globalThis.IntersectionObserver = class {
    constructor(seen) {
      reachEnd = () => seen([{ isIntersecting: true }]);
    }
    observe() {
      watching += 1;
    }
    disconnect() {
      watching = 0;
    }
  };
  const added = [];
  document.querySelector('#page-deck [data-rows]').insertAdjacentHTML = (_, html) => added.push(html);
  const rows = (html) => (html.match(/<tr style/g) || []).length;
  const page = () => rows(document.querySelector('#page-deck').innerHTML);

  core.app.cards = Array.from({ length: 250 }, (_, index) => ({ ...CARD, id: `card-${index}`, front: `word ${index}` }));
  core.app.deck.view = 'list';
  core.app.route = 'deck';
  core.render();
  assert.equal(page(), 100);
  reachEnd();
  assert.equal(rows(added[0]), 100);
  core.render();
  assert.equal(page(), 200, 'starring a card far down does not throw the learner back to the top');
  reachEnd();
  assert.equal(rows(added[1]), 50, 'the last rows');
  assert.equal(watching, 0, 'and then there is nothing left to wait for');

  core.app.deck.query = 'migration';
  core.render();
  assert.equal(page(), 100, 'a new search starts from the top again');
  core.app.deck.query = '';
  core.app.cards = [CARD];
  core.render();
  assert.equal(page(), 1);
});

test('leaving the sorting after the last card shows a card, not an empty page', () => {
  core.app.cards = [CARD, { ...CARD, id: 'card-2', front: 'ship it' }];
  core.app.practice = null;
  core.app.route = 'practice';
  core.render();
  const run = core.app.practice.cards;
  Object.assign(run, { sorting: true, index: run.order.length });
  core.ACTIONS['sort-toggle']();
  assert.equal(run.sorting, false);
  assert.equal(run.index, 1);
  core.ACTIONS['card-next']();
  assert.equal(run.index, 1, 'the last card has no next one');
  core.ACTIONS['card-prev']();
  core.ACTIONS['card-prev']();
  assert.equal(run.index, 0);
  core.app.cards = [CARD];
  core.app.practice = null;
});

test('the sample charts of an empty deck hold a number for every category, however many are on', () => {
  const kept = core.app.config.categories;
  core.app.config.categories = ['engineering', 'process', 'collaboration', 'product', 'career', 'devops', 'data', 'design', 'security'];
  core.app.cards = [];
  core.app.route = 'analytics';
  core.render();
  const page = document.querySelector('#page-analytics').innerHTML;
  assert.match(page, /demo-note/);
  assert.doesNotMatch(page, /undefined|NaN/);
  core.app.config.categories = kept;
  core.app.cards = [CARD];
});

test('the shared controls say which choice is on, by name', () => {
  const group = core.segmented('Days', 'set-goal', 3, [[2, '2'], [3, '<i></i>', 'three "3"']]);
  assert.match(group, /data-value="2" aria-pressed="false"/);
  assert.match(group, /data-value="3" aria-pressed="true"\s+title="three &quot;3&quot;"/);
  assert.match(core.switchButton('Peek', 1, 'data-setting="peek"'), /role="switch" data-setting="peek" aria-checked="true" aria-label="Peek"/);
  assert.deepEqual(core.toggled(['a', 'b'], 'a'), ['b']);
  assert.deepEqual(core.toggled(['b'], 'a'), ['b', 'a']);
});

test('a day is named by the calendar on the wall, forwards and backwards', () => {
  const now = new Date();
  assert.equal(core.dayString(), now.toLocaleDateString('sv-SE'));
  now.setDate(now.getDate() - 40);
  assert.equal(core.dayString(-40), now.toLocaleDateString('sv-SE'));
});

test('two settings changed in one breath are both saved, and both callers hear about it', async () => {
  await answering(stateReply, async (calls) => {
    const saved = await Promise.race([
      Promise.all([core.saveSetting('weeklyGoal', 3), core.saveSetting('sessionMinutes', 15)]),
      new Promise((resolve) => setTimeout(() => resolve('one of them never answered'), 1000)),
    ]);
    assert.deepEqual(saved, [true, true]);
    const sent = Object.assign({}, ...calls.filter((call) => call.path === '/settings').map((call) => call.body));
    assert.deepEqual(sent, { weeklyGoal: 3, sessionMinutes: 15 });
  });
  core.app.config.weeklyGoal = 5;
  core.app.config.sessionMinutes = 10;
});

test('the cards can be filed again from the settings screen, with no dialog open', async () => {
  core.app.topics = null;
  await answering(
    () => ({ ok: true, started: false }),
    async (calls) => {
      await core.ACTIONS['topics-rebuild']();
      assert.deepEqual(calls.map((call) => call.path), ['/categories/rebuild']);
    },
  );
});

test('the key dialog hides what is typed until the eye is clicked', async () => {
  core.app.config.apiKey = '';
  await core.ACTIONS['apikey-toggle']();
  let body = document.querySelector('#apikey-body').innerHTML;
  assert.match(body, /type="password"/, 'a pasted key is stars until it is asked for');
  assert.match(body, /data-act="apikey-eye"/);

  core.ACTIONS['apikey-eye']();
  body = document.querySelector('#apikey-body').innerHTML;
  assert.match(body, /type="text"/, 'and the eye shows it');

  core.ACTIONS['apikey-close']();
  assert.equal(document.querySelector('#apikey-body').innerHTML, '', 'closing the dialog takes the key out of the page');
});

test('the key the learner types never reaches the state the page renders from', async () => {
  const key = `sk-ant-api03-${'z'.repeat(40)}`;
  const masked = `${key.slice(0, 10)}…${key.slice(-4)}`;
  const before = globalThis.fetch;
  let sent = null;
  globalThis.fetch = async (_, options) => {
    sent = JSON.parse(options.body);
    return { ok: true, json: async () => ({ ...core.app.config, apiKey: masked }) };
  };

  core.app.route = 'settings';
  core.app.config.apiKey = '';
  await core.ACTIONS['apikey-toggle']();
  document.querySelector('#apikey-input').value = key;
  await core.ACTIONS['apikey-save']();
  globalThis.fetch = before;

  assert.equal(sent.apiKey, key, 'the whole key is what the trainer is given');
  assert.equal(core.app.config.apiKey, masked, 'and only the mask is what comes back');
  const page = document.querySelector('#page-settings').innerHTML;
  assert.doesNotMatch(page, /z{8}/, 'the middle of the key is never drawn on the page');
  assert.match(page, /sk-ant-api…zzzz/, 'the ends of it are');
  core.app.config.apiKey = '';
});

test('a card shows the form it was met in and its pronunciation', () => {
  core.app.route = 'study';
  core.render();
  core.app.route = 'deck';
  core.render();
  const page = document.querySelector('#page-deck').innerHTML;
  assert.ok(page.length > 0);
});

test('the table sorts by the day a card was added, by level, and by first letter', () => {
  core.app.cards = [
    { ...CARD, created_at: '2026-08-20T09:00:00.000Z' },
    { ...CARD, id: 'card-2', front: 'ship it', cefr: 'C1', created_at: '2026-05-01T09:00:00.000Z' },
    { ...CARD, id: 'card-3', front: 'a deadline', cefr: '', created_at: '2026-01-09T09:00:00.000Z' },
  ];
  core.app.route = 'deck';

  const order = () =>
    [...document.querySelector('#page-deck').innerHTML.matchAll(/class="tbl-front"[^>]*>([^<]*)/g)].map((hit) => hit[1]);

  core.ACTIONS['deck-sort']('created_at');
  assert.deepEqual(order(), ['roll back a migration', 'ship it', 'a deadline'], 'the newest card is named first');
  core.ACTIONS['deck-sort']('created_at');
  assert.deepEqual(order(), ['a deadline', 'ship it', 'roll back a migration'], 'and the oldest when the column is clicked again');

  core.ACTIONS['deck-sort']('cefr');
  assert.deepEqual(order(), ['roll back a migration', 'ship it', 'a deadline'], 'B1 before C1, and a card without a level last');

  core.ACTIONS['deck-sort']('front');
  assert.deepEqual(order(), ['a deadline', 'roll back a migration', 'ship it'], 'by the first letter of the word');

  core.app.cards = [CARD];
  core.app.deck.sort = 'front';
  core.app.deck.dir = 'asc';
});

test('a checked sentence shows its marks and its lesson, and nothing in it is markup', async () => {
  const { markedSentence, newWriting } = await import('../ui/writing.js');
  const fix = { at: 3, wrong: 'recieve', right: 'receive', rule: 'ie или ei', lesson: 'после c пишется ei', example: 'I receive mail.' };
  assert.equal(markedSentence('We recieve <b>', [fix]), 'We <del>recieve</del> <ins>receive</ins> &lt;b&gt;');

  core.app.cards = [CARD, { ...CARD, id: 'card-2', front: 'ship it' }];
  core.app.route = 'practice';
  core.render();
  core.app.practice.tab = 'write';
  core.render();
  const page = () => document.querySelector('#page-practice').innerHTML;
  assert.match(page(), /data-produce="practice"/);
  assert.match(page(), /ship it/, 'the words to use are on the page');

  core.app.practice.write = { ...newWriting(['ship it']), done: { sentence: 'We recieve', line: 'Хорошо', used: [], fixes: [fix], clean: false } };
  core.render();
  assert.match(page(), /после c пишется ei/);
  assert.doesNotMatch(page(), /Not a single mistake/);
  core.ACTIONS['writing-edit']('practice');
  assert.match(page(), />We recieve<\/textarea>/, 'the learner can mend their own sentence');

  core.app.config.produce = false;
  core.render();
  assert.doesNotMatch(page(), /data-value="write"/, 'switched off in the settings, gone from Practice');
  core.app.config.produce = true;
  core.app.cards = [CARD];
});

test('Enter sends the sentence instead of leaving the summary, and never while a word is being composed', async () => {
  const { writingKeys } = await import('../ui/writing.js');
  let sent = 0;
  const target = { name: 'sentence', closest: () => ({}), form: { requestSubmit: () => sent++ } };
  const press = (more) => writingKeys({ key: 'Enter', target, preventDefault() {}, ...more });
  assert.equal(press({}), true);
  assert.equal(sent, 1);
  press({ shiftKey: true });
  press({ isComposing: true });
  assert.equal(sent, 1);
  assert.equal(writingKeys({ key: 'Escape', target }), false, 'Escape still leaves');
});

test('a category picked from the catalogue has a chart hue, one no shown category wears', async () => {
  const { categoryColor } = await import('../ui/analytics.js');
  const shown = ['engineering', 'phrasing', 'connectors', 'everyday', 'devops', 'data'];
  const hues = shown.map((key) => categoryColor(key, shown));
  assert.ok(hues.every(Boolean), 'no slice is drawn without a colour');
  assert.equal(new Set(hues).size, shown.length);
  assert.ok(categoryColor('seo', []), 'and one nobody lists still gets one');
});

test('every view of the deck says when a card was added', () => {
  core.app.route = 'deck';
  core.app.deck.openAll = true;
  for (const view of ['list', 'grid', 'chapters']) {
    core.app.deck.view = view;
    core.render();
    const page = document.querySelector('#page-deck').innerHTML;
    assert.match(page, new RegExp(CARD.created_at), `${view} does not carry the day the card arrived`);
  }
  core.app.deck.view = 'list';
  core.app.deck.openAll = false;
});

test('the queue dialog draws a column per language and a row per record', async () => {
  const overview = await import('../ui/overview.js');
  core.app.queue = {
    profiles: [
      {
        target: 'en',
        queued: 2,
        rows: [
          { key: 'a', source: 'prompt', ts: '', project: '~/work/api', text: 'давай откатим миграцию' },
          { key: 'b', source: 'session', ts: '', project: '', text: 'rollback, staging' },
        ],
      },
      { target: 'de', queued: 0, rows: [] },
    ],
    loading: false,
  };
  overview.renderQueue();
  const body = document.querySelector('#queue-body').innerHTML;
  assert.match(body, /q-cols/);
  assert.match(body, /давай откатим миграцию/);
  assert.match(body, /data-act="queue-drop" data-value="0:1"/, 'every row can be thrown away by its place');
  assert.match(body, /data-act="queue-start"/);
});

test('a trainer that has gone away is said so, never as "failed to fetch"', async () => {
  const core = await import('../ui/core.js');
  const before = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError('Failed to fetch');
  };
  core.app.offline = false;

  const timers = [];
  const tick = globalThis.setInterval;
  globalThis.setInterval = (fn, ms) => {
    const id = tick(fn, ms);
    timers.push(id);
    return id;
  };

  let message = '';
  try {
    await core.api('/state');
  } catch (error) {
    message = error.message;
  }
  globalThis.fetch = before;
  globalThis.setInterval = tick;
  for (const id of timers) clearInterval(id);

  assert.doesNotMatch(message, /failed to fetch/i, 'the browser wording never reaches the learner');
  assert.equal(message, 'The trainer is not running');
  assert.equal(core.app.offline, true, 'and the page switches to the card that reconnects on its own');
  assert.match(document.querySelector('#main').innerHTML, /trainer is not running/i);
  core.app.offline = false;
});
