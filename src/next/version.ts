import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

/**
 * The version of Next reading this config, or null when it cannot be found.
 *
 * That is the Next that Node was started with, if it was: `next dev apps/web` works from a
 * folder with another version in it, or none. Otherwise, as with a custom server, it is
 * the one the working directory has. Never the one this file would find, because a linked
 * xray has its own Next, or none.
 */
export function nextVersion(): [major: number, minor: number] | null {
  try {
    // Through `node_modules/.bin/next`, which is a symlink.
    const script = process.argv[1] ? realpathSync(process.argv[1]) : '';
    const from = /[\\/]next[\\/]dist[\\/]/.test(script) ? script : join(process.cwd(), 'next.config.js');
    const { version } = createRequire(from)('next/package.json') as { version: string };
    const [, major, minor] = /^(\d+)\.(\d+)\./.exec(version)!;
    return [Number(major), Number(minor)];
  } catch {
    return null;
  }
}
