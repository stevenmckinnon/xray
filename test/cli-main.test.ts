/**
 * The compiled command, run as a user runs it. `pnpm test` builds first.
 *
 * Nothing here needs a browser: these are the paths that end before one launches.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
let scratch: string;

// Each run is a new process, and one that loads Playwright is half a second of work with a
// processor to itself. Sharing one with thirty others, it is many times that.
vi.setConfig({ testTimeout: 60_000 });

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'xray-cli-'));
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function xray(args: string[], env: Record<string, string> = {}, base = root) {
  const { NO_COLOR: _n, FORCE_COLOR: _f, XRAY_DEBUG: _d, ...clean } = process.env;
  return spawnSync(process.execPath, [join(base, 'dist/cli/main.js'), ...args], {
    encoding: 'utf8',
    env: { ...clean, ...env },
  });
}

describe('xray', () => {
  it('prints its version', () => {
    for (const flag of ['--version', '-v']) {
      expect(xray([flag])).toMatchObject({ status: 0, stdout: `${version}\n`, stderr: '' });
    }
  });

  it('prints usage and succeeds when given nothing', () => {
    const { status, stdout } = xray([]);
    expect(status).toBe(0);
    expect(stdout).toContain('xray record <url>');
  });

  it('exits 2 on a usage error, with nothing on stdout', () => {
    const { status, stdout, stderr } = xray(['record', 'http://a.test', '--basline', 'b.json']);
    expect(status).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toBe(
      'xray: Unknown option "--basline". Did you mean --baseline?\nRun `xray --help` to see every option.\n',
    );
    expect(xray(['record']).status).toBe(2);
  });

  it('colours errors only when asked', () => {
    expect(xray(['record'], { FORCE_COLOR: '1' }).stderr).toContain('\u001b[31mxray:');
    expect(xray(['record'], { FORCE_COLOR: '1', NO_COLOR: '1' }).stderr).not.toContain('\u001b');
  });

  it('says what is wrong with a baseline before launching anything', () => {
    const missing = xray(['record', 'http://a.test', '--baseline', join(scratch, 'none.json')]);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain('Create it with --update-baseline.');

    const wrong = join(scratch, 'wrong.json');
    writeFileSync(wrong, 'null');
    expect(xray(['record', 'http://a.test', '--baseline', wrong]).stderr).toContain('not an xray recording');
  });

  it('names the baseline and the finding that is damaged, with no stack trace', () => {
    const path = join(scratch, 'damaged.json');
    for (const [findings, problem] of [
      ['[null]', 'finding 1 is not an object'],
      ['[{"file":3}]', 'finding 1 has the wrong type for `file`, which must be text or null'],
    ]) {
      writeFileSync(path, `{"version":1,"findings":${findings}}`);
      const { status, stdout, stderr } = xray(['record', 'http://a.test', '--baseline', path]);
      expect(status).toBe(2);
      expect(stdout).toBe('');
      expect(stderr).toBe(
        `xray: The baseline at ${path} is damaged: ${problem}. Restore it, or re-record it with --update-baseline.\n`,
      );
    }
  });

  it('explains a missing Playwright, and shows the cause with --debug', () => {
    // A copy with no node_modules above it, which is what a user without the peer has.
    const bare = join(scratch, 'bare');
    mkdirSync(join(bare, 'dist'), { recursive: true });
    for (const dir of ['cli', 'shared']) cpSync(join(root, 'dist', dir), join(bare, 'dist', dir), { recursive: true });
    cpSync(join(root, 'package.json'), join(bare, 'package.json'));

    const { status, stderr } = xray(['record', 'http://a.test'], {}, bare);
    expect(status).toBe(2);
    expect(stderr).toBe(
      'xray: This command needs Playwright, which is not installed.\n' +
        'Add `playwright` to your dev dependencies, then run: npx playwright install chromium\n',
    );
    expect(xray(['record', 'http://a.test', '--debug'], {}, bare).stderr).toContain('ERR_MODULE_NOT_FOUND');
    expect(xray(['record', 'http://a.test'], { XRAY_DEBUG: '1' }, bare).stderr).toContain('ERR_MODULE_NOT_FOUND');
  });

  it('explains a missing browser binary', () => {
    const { status, stderr } = xray(['record', 'http://a.test'], { PLAYWRIGHT_BROWSERS_PATH: scratch });
    expect(status).toBe(2);
    expect(stderr).toBe(
      'xray: Playwright is installed but its Chromium is not.\nRun: npx playwright install chromium\n',
    );
  });
});
