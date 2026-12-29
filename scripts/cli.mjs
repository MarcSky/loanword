import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function flag(name, argv = process.argv) {
  const prefix = `--${name}=`;
  return argv.find((arg) => String(arg).startsWith(prefix))?.slice(prefix.length);
}

export function isMain(moduleUrl, script = process.argv[1]) {
  try {
    return moduleUrl === pathToFileURL(realpathSync(script)).href;
  } catch {
    return false;
  }
}
