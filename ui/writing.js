import { ACTIONS, api, app, esc, icon, langAttrs, languageName, refresh, render, t, toastError } from './core.js';
import { MAX_CHARS } from './limits.js';

const OWNERS = {
  study: () => app.session?.writing,
  practice: () => app.practice?.write,
};

export const newWriting = (words, sessionId = null) => ({ words, sessionId, draft: '', done: null, busy: false });

function wordTags(words) {
  const meanings = new Map(app.cards.map((card) => [card.front, card.back]));
  return `<ul class="writing-words">${words
    .map(
      (word) => `<li><b ${langAttrs(app.config.target)}>${esc(word)}</b>${
        meanings.has(word) ? `<span ${langAttrs(app.config.native)}>${esc(meanings.get(word))}</span>` : ''
      }</li>`,
    )
    .join('')}</ul>`;
}

function writingForm(owner, run, extra) {
  return `<form data-produce="${owner}">
    <p class="field-hint">${esc(t('Try to use two of these'))}</p>
    ${wordTags(run.words)}
    <textarea class="input" name="sentence" rows="3" maxlength="${MAX_CHARS.sentence}" ${langAttrs(app.config.target)}
      spellcheck="false" ${run.busy ? 'readonly' : ''} aria-label="${esc(t('Your sentence'))}"
      placeholder="${esc(t('Write one sentence in {lang}', { lang: languageName(app.config.target) }))}">${esc(run.draft)}</textarea>
    <div class="writing-foot">
      <button class="btn btn-primary" type="submit" ${run.busy ? 'disabled' : ''}>
        ${run.busy ? '<span class="spinner" aria-hidden="true"></span>' : icon('check', 'icon-sm icon')}
        ${esc(run.busy ? t('Reading your sentence…') : t('Check my sentence'))}
      </button>
      ${run.busy ? '' : extra}
    </div>
  </form>`;
}

export function markedSentence(sentence, fixes) {
  let cursor = 0;
  let out = '';
  for (const fix of fixes) {
    out += esc(sentence.slice(cursor, fix.at));
    out += `<del>${esc(fix.wrong)}</del>${fix.right ? ` <ins>${esc(fix.right)}</ins>` : ''}`;
    cursor = fix.at + fix.wrong.length;
  }
  return out + esc(sentence.slice(cursor));
}

function lessonCard(fix) {
  return `<li class="lesson">
    ${fix.rule ? `<h3 ${langAttrs(app.config.native)}>${esc(fix.rule)}</h3>` : ''}
    <p class="lesson-pair" ${langAttrs(app.config.target)}><del>${esc(fix.wrong)}</del>${
      fix.right ? `${icon('arrow-right', 'icon-sm icon')}<ins>${esc(fix.right)}</ins>` : ''
    }</p>
    ${fix.lesson ? `<p ${langAttrs(app.config.native)}>${esc(fix.lesson)}</p>` : ''}
    ${fix.example ? `<p class="lesson-example" ${langAttrs(app.config.target)}>${esc(fix.example)}</p>` : ''}
  </li>`;
}

function feedback(owner, done) {
  return `<div class="writing-done enter" role="status">
    <p class="writing-line">
      ${icon(done.clean ? 'check-circle' : 'sparkle', 'icon')}
      <span>${done.clean ? `<b>${esc(t('Not a single mistake'))}</b> ` : ''}<span ${langAttrs(app.config.native)}>${esc(done.line)}</span></span>
    </p>
    <p class="writing-sentence" ${langAttrs(app.config.target)}>${markedSentence(done.sentence, done.fixes)}</p>
    ${done.fixes.length ? `<ol class="lessons">${done.fixes.map(lessonCard).join('')}</ol>` : ''}
    ${done.used.length ? `<p class="field-hint">${esc(t('Counted as practice: {words}', { words: done.used.join(', ') }))}</p>` : ''}
    <div class="writing-foot">
      ${
        done.clean
          ? ''
          : `<button class="btn btn-primary" data-act="writing-edit" data-value="${owner}">${icon('pencil-simple', 'icon-sm icon')} ${esc(t('Fix it myself'))}</button>`
      }
      <button class="btn ${done.clean ? 'btn-primary' : ''}" data-act="writing-again" data-value="${owner}">${icon('arrow-counter-clockwise', 'icon-sm icon')} ${esc(t('Write another'))}</button>
    </div>
  </div>`;
}

export const writingBlock = (owner, run, extra = '') =>
  `<div class="writing">${run.done ? feedback(owner, run.done) : writingForm(owner, run, extra)}</div>`;

function reopen(owner, draft) {
  const run = OWNERS[owner]?.();
  if (!run?.done) return;
  run.draft = draft(run.done);
  run.done = null;
  render();
  document.querySelector(`#page-${owner} [name="sentence"]`)?.focus();
}

Object.assign(ACTIONS, {
  'writing-edit': (owner) => reopen(owner, (done) => done.sentence),
  'writing-again': (owner) => reopen(owner, () => ''),
});

export function writingKeys(event) {
  if (event.key === 'Escape' || !event.target.closest?.('.writing')) return false;
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.target.name === 'sentence') {
    event.preventDefault();
    event.target.form.requestSubmit();
  }
  return true;
}

document.addEventListener('input', (event) => {
  if (event.target.name !== 'sentence') return;
  const run = OWNERS[event.target.form?.dataset.produce]?.();
  if (run) run.draft = event.target.value;
});

document.addEventListener('submit', async (event) => {
  const form = event.target.closest('[data-produce]');
  if (!form) return;
  event.preventDefault();
  const run = OWNERS[form.dataset.produce]?.();
  if (!run || run.busy || !run.draft.trim()) return;
  run.busy = true;
  render();
  try {
    run.done = await api('/produce', { sessionId: run.sessionId, sentence: run.draft, words: run.words });
  } catch (error) {
    toastError(error, t('Could not send that'));
  }
  run.busy = false;
  if (run.done?.used.length) await refresh();
  else render();
});
