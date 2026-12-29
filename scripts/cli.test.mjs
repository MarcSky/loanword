import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { flag, isMain } from './cli.mjs';
import { PLUGIN_ROOT } from './store-paths.mjs';

test('a flag is read whole, and a missing one is told apart from an empty one', () => {
  const argv = ['node', 'serve.mjs', '--from=en>ka', '--pick=', '--query=a=b'];
  assert.equal(flag('from', argv), 'en>ka');
  assert.equal(flag('query', argv), 'a=b', 'an equals sign inside the value stays');
  assert.equal(flag('pick', argv), '');
  assert.equal(flag('level', argv), undefined);
  assert.equal(flag('fro', argv), undefined, 'the start of a name is not the name');
});

test('a module knows when it was imported rather than run', () => {
  assert.equal(isMain(import.meta.url, new URL('./store.mjs', import.meta.url).pathname), false);
  assert.equal(isMain(import.meta.url, ''), false);
  assert.equal(isMain(import.meta.url, '/nowhere/at/all.mjs'), false);
});

test('the prompt hook captures wherever the plugin is installed', () => {
  const home = mkdtempSync(join(tmpdir(), 'loanword-cli-'));
  try {
    const spaced = join(home, 'José Ángel', 'plugin');
    mkdirSync(spaced, { recursive: true });
    for (const name of ['scripts', 'ui', 'data', 'package.json']) {
      cpSync(join(PLUGIN_ROOT, name), join(spaced, name), {
        recursive: true,
        filter: (path) => !/\/ui\/(art|vendor|fonts)(\/|$)/.test(path),
      });
    }
    const linked = join(home, 'linked');
    symlinkSync(spaced, linked);

    for (const [index, root] of [spaced, linked].entries()) {
      const data = join(home, `data-${index}`);
      execFileSync(process.execPath, [join(root, 'scripts', 'capture.mjs'), '--source=prompt'], {
        input: JSON.stringify({ prompt: 'нам нужно срочно откатить эту миграцию, индекс не успевает', cwd: home }),
        env: {
          ...process.env,
          CLAUDE_PLUGIN_ROOT: root,
          CLAUDE_PLUGIN_DATA: data,
          CLAUDE_PLUGIN_OPTION_NATIVE_LANG: 'ru',
          CLAUDE_PLUGIN_OPTION_TARGET_LANG: 'en',
        },
      });
      assert.ok(readdirSync(data).includes('queue.en.jsonl'), `nothing was captured from ${root}`);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
