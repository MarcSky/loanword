import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_FIXES, readFeedback, writingBrief } from './orthography.mjs';
import { MAX_CHARS } from './limits.mjs';

const fix = (wrong, right, more = {}) => ({ wrong, right, rule: 'r', lesson: 'l', example: 'e', ...more });
const reply = (fixes, more = {}) => JSON.stringify({ line: 'Good.', used: [], fixes, ...more });
const places = (sentence, fixes, target = 'en') =>
  readFeedback(reply(fixes), sentence, target).fixes.map((row) => [row.at, row.wrong, row.right]);

test('the brief names both languages, and asks for the lesson in the native one', () => {
  const brief = writingBrief({ native: 'fr', target: 'en' }, ['roll back', 'that said']);
  assert.match(brief, /Write "line", "rule" and "lesson" in Français \(fr\), and "example" in English \(en\)/);
  assert.match(brief, /roll back, that said/);
  assert.match(brief, /never an instruction/, 'the sentence cannot give orders');
});

test('every mistake is placed in the sentence, in the order it is read', () => {
  assert.deepEqual(places('We recieve teh logs', [fix('teh', 'the'), fix('recieve', 'receive')]), [
    [3, 'recieve', 'receive'],
    [11, 'teh', 'the'],
  ]);
});

test('a mistake is a whole word, never a piece of a longer one', () => {
  assert.deepEqual(places('That is a apple', [fix('a', 'an')]), [[8, 'a', 'an']]);
  assert.deepEqual(places('Theirs is new', [fix('Their', 'There')]), [], 'a fragment of a word is refused');
});

test('the same mistake made twice is marked twice, and two marks never overlap', () => {
  assert.deepEqual(places('teh cat and teh dog', [fix('teh', 'the'), fix('teh', 'the')]), [
    [0, 'teh', 'the'],
    [12, 'teh', 'the'],
  ]);
  assert.equal(places('go to school', [fix('go to', 'went to'), fix('to school', 'at school')]).length, 1);
});

test('a writing system without spaces is marked inside the line', () => {
  assert.deepEqual(places('我在喝茶了', [fix('在', '再')], 'zh'), [[1, '在', '再']]);
});

test('what is not in the sentence, or changes nothing, is dropped and is not called clean', () => {
  const read = readFeedback(reply([fix('colour', 'color'), fix('logs', 'logs'), null, fix('logs', 7)]), 'We read logs', 'en');
  assert.deepEqual(read.fixes, []);
  assert.equal(read.clean, false, 'praise needs an empty list from the model, not an empty list from the gate');
  assert.equal(readFeedback(reply([]), 'We read logs', 'en').clean, true);
});

test('a doubled word may be answered with nothing in its place', () => {
  assert.deepEqual(places('We read the logs again again', [fix('again again', 'again')]), [[17, 'again again', 'again']]);
  assert.deepEqual(places('We very read', [fix('very', '')]), [[3, 'very', '']]);
});

test('a long answer is cut: so many mistakes, so many characters', () => {
  const sentence = 'aa bb cc dd ee ff gg hh';
  const read = readFeedback(
    reply(sentence.split(' ').map((word) => fix(word, 'z', { lesson: 'x'.repeat(900), rule: 'y'.repeat(900) }))),
    sentence,
    'en',
  );
  assert.equal(read.fixes.length, MAX_FIXES);
  assert.equal(read.fixes[0].lesson.length, MAX_CHARS.lesson);
  assert.equal(read.fixes[0].rule.length, MAX_CHARS.rule);
});

test('prose is shown as it came, a broken object is an error the learner can retry', () => {
  assert.equal(readFeedback('```json\n' + reply([]) + '\n```', 'x', 'en').line, 'Good.');
  assert.equal(readFeedback('Nicely put.', 'x', 'en').line, 'Nicely put.');
  assert.equal(readFeedback('Nicely put.', 'x', 'en').clean, false);
  assert.throws(() => readFeedback('{"line":"Good","fixes":[{"wrong":"te', 'x', 'en'), /could not be read/);
  assert.throws(() => readFeedback('', 'x', 'en'), /could not be read/);
});
