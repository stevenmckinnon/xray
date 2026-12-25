#!/usr/bin/env node
/**
 * `xray record <url>` — sweep a page in a real browser and compare against a
 * baseline.
 *
 * The analysis needs a resolved cascade, so it has to run in a browser; there is
 * no headless shortcut. Playwright is an optional peer rather than a dependency,
 * because a design system that wants this in CI almost certainly has it already,
 * and one that does not should not be made to install a browser to use the Vite
 * plugin.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findingsProblem, painter, plural, RECORDING_VERSION, type Recording } from '../shared/recording.js';
import { parseArgs, UsageError, USAGE, type RecordCommand } from './args.js';
import { wantsColor } from './color.js';
import { CLIENT_WAIT, stageLimits, within } from './deadline.js';
import { CliError, describeFailure, stripAnsi } from './errors.js';
import { BROKEN, render, truncationWarning } from './output.js';
import { packageVersion } from './version.js';

interface BrowserLike {
  newPage(): Promise<PageLike>;
  close(): Promise<void>;
}

interface ResponseLike {
  status(): number;
  url(): string;
  request(): { isNavigationRequest(): boolean };
  frame(): unknown;
}

interface PageLike {
  goto(url: string, options: { waitUntil: 'load'; timeout: number }): Promise<unknown>;
  mainFrame(): unknown;
  waitForSelector(selector: string, options: { timeout: number }): Promise<unknown>;
  addScriptTag(options: { path: string }): Promise<unknown>;
  evaluate<T>(fn: string): Promise<T>;
  on(event: 'pageerror', handler: (error: Error) => void): void;
  on(event: 'response', handler: (response: ResponseLike) => void): void;
}

async function launch(): Promise<BrowserLike> {
  let playwright: { chromium: { launch(options: { headless: boolean }): Promise<BrowserLike> } };
  try {
    // The specifier is assembled at runtime so this file compiles and ships
    // without Playwright installed, which is the normal case: it is an optional
    // peer, needed only by the people who run this command.
    const specifier = 'playwright';
    playwright = (await import(specifier)) as never;
  } catch (cause) {
    throw new CliError(
      'This command needs Playwright, which is not installed.\n' +
        'Add `playwright` to your dev dependencies, then run: npx playwright install chromium',
      { cause },
    );
  }
  return playwright.chromium.launch({ headless: true });
}

/** The client bundle sits beside the compiled CLI in `dist`. */
function clientBundlePath(): string {
  return fileURLToPath(new URL('../client.js', import.meta.url));
}

function readBaseline(path: string): Recording {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (cause) {
    throw new CliError(`Could not read the baseline at ${path}. Create it with --update-baseline.`, {
      cause,
    });
  }

  let parsed: Partial<Recording> | null;
  try {
    parsed = JSON.parse(raw) as Partial<Recording> | null;
  } catch (cause) {
    throw new CliError(
      `The baseline at ${path} is not valid JSON. Re-record it with --update-baseline.`,
      { cause },
    );
  }
  if (!parsed || !Array.isArray(parsed.findings)) {
    throw new CliError(
      `The file at ${path} is not an xray recording. Re-record it with --update-baseline.`,
    );
  }
  if (parsed.version !== RECORDING_VERSION) {
    throw new CliError(
      `The baseline at ${path} was written by an incompatible version ` +
        `(${parsed.version}, this build reads ${RECORDING_VERSION}). Re-record it with --update-baseline.`,
    );
  }
  const problem = findingsProblem(parsed.findings);
  if (problem) {
    throw new CliError(
      `The baseline at ${path} is damaged: ${problem}. Restore it, or re-record it with --update-baseline.`,
    );
  }
  return parsed as Recording;
}

function writeRecording(path: string, recording: Recording): void {
  try {
    writeFileSync(path, `${JSON.stringify(recording, null, 2)}\n`);
  } catch (cause) {
    throw new CliError(`Could not write to ${path}. Check that the folder exists and is writable.`, {
      cause,
    });
  }
}

/**
 * Annotations need paths from the repository root, and recorded paths are relative
 * to the app. They differ in a monorepo, where the command runs in the app's own
 * folder: when the file is really there, say where it is from the root.
 */
function mapFile(file: string): string {
  const workspace = process.env['GITHUB_WORKSPACE'];
  const absolute = resolve(file);
  if (!workspace || !existsSync(absolute)) return file;
  const fromRoot = relative(workspace, absolute).split(sep).join('/');
  return fromRoot.startsWith('..') ? file : fromRoot;
}

const CLIENT_POLL = 25;

interface ClientFound {
  client: NonNullable<Recording['client']>;
  /** The page is set up for xray, and yet no client came. */
  expected: boolean;
  waited: number;
}

/**
 * Make sure there is a client on the page, preferring the page's own: it has the options
 * the app was set up with, and those can decide what is reported.
 */
async function ensureClient(page: PageLike): Promise<ClientFound> {
  const started = Date.now();
  for (;;) {
    // Polled from here because Playwright's `waitForFunction` needs `eval`, which a page's
    // Content Security Policy can forbid.
    const { loaded, stamped } = await page.evaluate<{ loaded: boolean; stamped: boolean }>(
      `({ loaded: !!window.__xray, stamped: !!document.querySelector('[data-xray-src]') })`,
    );
    const waited = Date.now() - started;
    if (loaded) return { client: 'page', expected: true, waited };
    if (waited >= (stamped ? CLIENT_WAIT.stamped : CLIENT_WAIT.unstamped)) {
      await page.addScriptTag({ path: clientBundlePath() });
      // Looked for once more, in the same turn, in case the page's own came in just now.
      const client = await page.evaluate<ClientFound['client']>(
        `window.__xray ? 'page' : (window.__xrayClient.start({}), 'injected')`,
      );
      return { client, expected: stamped, waited };
    }
    await new Promise((done) => setTimeout(done, CLIENT_POLL));
  }
}

/** The same address, whether or not the browser has added a slash or dropped a hash. */
function sameUrl(a: string, b: string): boolean {
  const plain = (url: string) => new URL(url).href.split('#')[0];
  return plain(a) === plain(b);
}

/**
 * Follow the status of the document on screen, after redirects and any move the page makes
 * by itself. A page with no HTTP status is allowed.
 */
function watchHttpErrors(page: PageLike, command: RecordCommand) {
  let failed: { status: number; url: string } | null = null;
  page.on('response', (response) => {
    if (!response.request().isNavigationRequest() || response.frame() !== page.mainFrame()) return;
    failed = response.status() >= 400 ? { status: response.status(), url: response.url() } : null;
  });
  const error = () => {
    if (!failed) return null;
    const from = sameUrl(failed.url, command.url) ? '' : ` (from ${command.url})`;
    return `${failed.url}${from} answered with HTTP ${failed.status}`;
  };
  return {
    error,
    /** An error page says nothing about the app, and a sweep of one reads as progress. */
    refuse() {
      const what = error();
      if (!what || command.allowHttpErrors) return;
      throw new CliError(
        `${what}, so the page was not checked.\n` +
          'Fix the page or the url, or pass --allow-http-errors to sweep the error page.',
      );
    },
  };
}

/** How long to let the browser close tidily. It is killed when this process exits. */
const CLOSE_LIMIT = 5000;

type Debug = (note: string) => Promise<void>;

async function sweep(command: RecordCommand, debug: Debug): Promise<Recording> {
  const browser = await launch();
  try {
    const page = await browser.newPage();
    const http = watchHttpErrors(page, command);
    try {
      return await sweepPage(page, command, http, debug);
    } catch (cause) {
      // The status explains a timeout or an interrupted sweep better than they explain themselves.
      http.refuse();
      throw cause;
    }
  } finally {
    // A failure to close must not hide the result, or the reason there is none.
    await within(browser.close(), CLOSE_LIMIT, 'The browser did not close.').catch(() => {});
  }
}

async function sweepPage(
  page: PageLike,
  command: RecordCommand,
  http: ReturnType<typeof watchHttpErrors>,
  debug: Debug,
): Promise<Recording> {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto(command.url, { waitUntil: 'load', timeout: command.timeout });
  http.refuse();
  if (command.wait) {
    await page.waitForSelector(command.wait, { timeout: command.timeout });
  }

  // After `--wait`, so the client has had that long to arrive as well.
  const limits = stageLimits(command.timeout);
  const { client, expected, waited } = await within(
    ensureClient(page),
    limits.client,
    `${command.url} stopped responding after it loaded: xray could not start on it within ${limits.client}ms.\n` +
      'Look for a script that never finishes. If the page is only slow, raise --timeout.',
  );
  await debug(
    client === 'page'
      ? `used the page's own client, found after ${waited}ms`
      : `used its own client with the default options: the page had none after ${waited}ms`,
  );

  const recording = await within(
    page.evaluate<Recording>(
      `window.__xray.record(${JSON.stringify({
        perSource: command.perSource,
        maxElements: command.maxElements,
      })})`,
    ),
    limits.sweep,
    `The sweep of ${command.url} did not finish within ${limits.sweep}ms.\n` +
      `Look for a script that never finishes. If the page is only large, set --timeout above ${limits.sweep}.`,
  );
  // Again, because a page can move to an error page while xray waits for its client.
  http.refuse();

  for (const { by, selector, reason, file, line, example, elements } of recording.ignored?.by ?? []) {
    const where = file ? ` at ${file}${line === null ? '' : `:${line}`}` : '';
    const why = selector ?? reason;
    await debug(`ignored ${example}${where}${elements > 1 ? ` ×${elements}` : ''}: ${by}${why ? ` (${why})` : ''}`);
  }

  recording.client = client;
  if (client === 'injected' && expected) {
    recording.warnings.push(
      `The page is set up for xray but its own client did not load within ${CLIENT_WAIT.stamped / 1000}s, ` +
        `so this sweep used the default options and not the app's.`,
    );
  }
  if (recording.scanned.truncated) recording.warnings.push(truncationWarning(recording));

  const error = http.error();
  if (error) recording.warnings.push(`${error}, so this may be a sweep of an error page.`);

  // The page throwing is not our failure, but it does mean the DOM may be half
  // rendered, and a sweep of half a page makes a misleading baseline.
  if (pageErrors.length) {
    recording.warnings.push(
      `The page threw ${plural(pageErrors.length, 'error')} while loading: ${pageErrors[0]}`,
    );
  }
  return recording;
}

function wantsDebug(argv: string[]): boolean {
  const { XRAY_DEBUG } = process.env;
  return argv.includes('--debug') || (!!XRAY_DEBUG && XRAY_DEBUG !== '0');
}

/** Resolves once the text is flushed: exiting sooner can cut a long report short in a pipe. */
function print(stream: NodeJS.WriteStream, text: string): Promise<void> {
  if (!text) return Promise.resolve();
  return new Promise((done) => stream.write(`${text}\n`, () => done()));
}

async function run(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (parsed === 'help') {
    await print(process.stdout, USAGE);
    return 0;
  }
  if (parsed === 'version') {
    await print(process.stdout, packageVersion());
    return 0;
  }

  // Before the sweep, so a mistyped path fails at once rather than after it.
  const baseline = parsed.baseline && !parsed.update ? readBaseline(parsed.baseline) : null;

  let recording: Recording;
  try {
    recording = await sweep(parsed, async (note) => {
      if (wantsDebug(argv)) await print(process.stderr, `debug: ${note}`);
    });
  } catch (cause) {
    if (cause instanceof CliError) throw cause;
    const raw = cause instanceof Error ? cause.message : String(cause);
    throw new CliError(describeFailure(raw, parsed), { cause });
  }

  if (parsed.out) writeRecording(parsed.out, recording);
  if (parsed.update) {
    // Everything past the cap would be reported as new by the first sweep that reached it.
    if (recording.scanned.truncated) {
      throw new CliError(`The baseline at ${parsed.baseline} was not written. ${truncationWarning(recording)}`);
    }
    writeRecording(parsed.baseline!, recording);
  }

  const { stdout, stderr, code } = render(parsed, recording, baseline, {
    stdoutColor: wantsColor(process.env, process.stdout.isTTY),
    stderrColor: wantsColor(process.env, process.stderr.isTTY),
    mapFile,
  });
  await print(process.stdout, stdout);
  await print(process.stderr, stderr);
  return code;
}

async function fail(error: unknown, argv: string[]): Promise<number> {
  const color = wantsColor(process.env, process.stderr.isTTY);
  const message = error instanceof Error ? error.message : String(error);
  await print(process.stderr, `${painter(color)('red', 'xray:')} ${message}`);

  if (error instanceof UsageError) {
    await print(process.stderr, 'Run `xray --help` to see every option.');
  }
  if (wantsDebug(argv)) {
    const cause = (error instanceof Error && error.cause) || error;
    const detail = cause instanceof Error ? (cause.stack ?? cause.message) : String(cause);
    await print(process.stderr, `\n${color ? detail : stripAnsi(detail)}`);
  }
  return BROKEN;
}

// `xray record ... | head` closes the pipe early. That is the reader being done, not
// an error, and it should not change the exit code.
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});

const argv = process.argv.slice(2);
run(argv)
  .catch((error: unknown) => fail(error, argv))
  .then((code) => process.exit(code));
