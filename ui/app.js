import {
  $,
  ACTIONS,
  RENDER,
  ROUTES,
  SHORTCUTS,
  app,
  applyTheme,
  esc,
  go,
  isTyping,
  load,
  loadLanguage,
  modal,
  offline,
  readAnalyticsHash,
  render,
  saveSetting,
  setRail,
  t,
} from './core.js';
import { bindTips, hideTip } from './charts.js';
import { RANGES, numberField } from './limits.js';
import { railOpen, railState } from './shell.js';

const storedRail = (() => {
  try {
    return localStorage.getItem('rail');
  } catch {
    return null;
  }
})();
document.documentElement.dataset.rail = railState(railOpen(innerWidth, storedRail));
import './settings.js';
import { renderDeck } from './deck.js';
import { studyKeys } from './study.js';
import { practiceKeys } from './practice.js';
import { writingKeys } from './writing.js';
import { watchBuild } from './overview.js';

function renderShortcuts() {
  $('#shortcuts h2').textContent = t('Keyboard');
  $('#shortcut-list').innerHTML = SHORTCUTS()
    .map(
      ([keys, what]) =>
        `<dt style="text-align:end">${keys.split(' ').map((key) => `<kbd>${esc(key)}</kbd>`).join('')}</dt>
         <dd style="margin:0;color:var(--ink-2)">${esc(what)}</dd>`,
    )
    .join('');
}

async function changeInterfaceLanguage(code) {
  await saveSetting('uiLang', code);
  await loadLanguage();
  renderShortcuts();
  render();
}

function openHashRoute() {
  const [route] = location.hash.replace(/^#\/?/, '').split('?');
  app.route = RENDER[route] ? route : 'overview';
  if (app.route === 'analytics') readAnalyticsHash(location.hash);
}

Object.assign(ACTIONS, {
  go,
  shortcuts: () => $('#shortcuts').showModal(),
  'close-shortcuts': () => $('#shortcuts').close(),
  rail: () => setRail(document.documentElement.dataset.rail === 'closed'),
  'pick-ui-lang': async (code) => {
    const menu = $('#ui-switcher');
    if (menu) menu.open = false;
    if ((app.config.uiLang || 'en') === code) return;
    await changeInterfaceLanguage(code);
  },
  drawer: () => {
    $('#drawer').open = true;
  },
});

$('#drawer').addEventListener('click', (event) => {
  if (event.target.closest('[data-act="go"]')) $('#drawer').open = false;
});
$('#drawer').addEventListener('wa-after-hide', () => $('.burger')?.focus());

document.addEventListener('click', (event) => {
  for (const open of document.querySelectorAll('details.switcher[open]')) {
    if (!open.contains(event.target)) open.open = false;
  }
  const trigger = event.target.closest('[data-act]');
  if (!trigger || trigger.getAttribute('aria-disabled') === 'true') return;
  const handler = ACTIONS[trigger.dataset.act];
  if (handler) {
    event.preventDefault();
    handler(trigger.dataset.value);
  }
});

document.addEventListener('input', (event) => {
  const field = event.target;
  if (field.id === 'deck-search') {
    app.deck.query = field.value;
    renderDeck();
    $('#deck-search').focus();
    return;
  }
  if (field.id === 'typed') {
    if (app.session) app.session.typed = field.value;
    return;
  }
  if (!field.dataset.setting) return;
  commitSetting(field, false);
});

document.addEventListener('change', (event) => {
  const field = event.target;
  if (field.dataset?.setting && RANGES[field.dataset.setting]) {
    commitSetting(field, true);
    return;
  }
  if (field.type !== 'number' || field.min === '' || field.max === '') return;
  const range = { min: Number(field.min), max: Number(field.max), fallback: Number(field.min) };
  field.value = numberField(field.value, range, field.value, true).text;
});

function commitSetting(field, settle) {
  const key = field.dataset.setting;
  const range = RANGES[key];
  let value = field.value;
  if (range) {
    const shown = numberField(field.value, range, app.config[key], settle);
    if (shown.text !== field.value) field.value = shown.text;
    value = shown.value;
  }
  if (value === undefined || value === app.config[key]) return;
  if (key === 'uiLang') changeInterfaceLanguage(value);
  else saveSetting(key, value);
}

document.addEventListener('click', async (event) => {
  const toggle = event.target.closest('[role="switch"][data-setting]');
  if (!toggle) return;
  const next = toggle.getAttribute('aria-checked') !== 'true';
  toggle.setAttribute('aria-checked', String(next));
  await saveSetting(toggle.dataset.setting, next);
  if (app.route === 'settings') render();
});

addEventListener('keydown', (event) => {
  if (writingKeys(event)) return;
  const typing = isTyping(event);

  if ((event.key === 'Enter' || event.key === ' ') && !typing) {
    const row = event.target.closest?.('[role="button"][data-act]');
    if (row) {
      event.preventDefault();
      ACTIONS[row.dataset.act]?.(row.dataset.value);
      return;
    }
  }

  if (event.key === '?' && !typing) return ACTIONS.shortcuts();
  if (event.key === 'Escape') {
    if ($('#help').open) return ACTIONS['close-help']();
    if ($('#shortcuts').open) return ACTIONS['close-shortcuts']();
    hideTip();
    if (app.deck.editing) return ACTIONS['edit-cancel']();
  }

  if (app.route === 'practice' && practiceKeys(event)) return event.preventDefault();

  if (app.route === 'study' && !(typing && event.key !== 'Enter' && event.key !== 'Escape')) {
    if (studyKeys(event)) return;
  }

  if (typing) return;
  if (event.key === '/') {
    event.preventDefault();
    if (app.route !== 'deck') go('deck');
    return $('#deck-search')?.focus();
  }
  if (event.key.toLowerCase() === 't') return ACTIONS.theme();
  if (event.key === '[') return ACTIONS.rail();
  if (app.route === 'study' && app.session) return;
  const index = Number(event.key);
  if (index >= 1 && index <= ROUTES.length) go(ROUTES[index - 1].id);
});

addEventListener('hashchange', () => {
  openHashRoute();
  render();
});

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (app.config.theme === 'system' || !app.config.theme) applyTheme('system');
});

modal('shortcuts');
modal('help');

bindTips(document);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

try {
  await loadLanguage();
  renderShortcuts();
  await load();
  openHashRoute();
  render();
  watchBuild();
} catch {
  offline();
}
