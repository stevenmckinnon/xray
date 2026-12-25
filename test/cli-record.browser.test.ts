/**
 * `xray record`, run as a user runs it against a page served over http. For what depends
 * on when the page loads its own client, and on how much of the page was swept.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { JsonDiff } from '../src/cli/output';
import type { Recording } from '../src/shared/recording';
import { findChromium } from './browser';

const chromium = await findChromium();
const dist = (file: string) => fileURLToPath(new URL(`../dist/${file}`, import.meta.url));

/** Two tokens move, which is one short of an axis unless the page's own options say otherwise. */
const CSS = `:root { --surface: #ffffff; --text-ink: #141414 } .dark { --surface: #0b0e14; --text-ink: #f0f0f0 }
  .card { background-color: #ffffff; color: #141414 }`;

/** How `<Xray />` does it: nothing at load, then a client with the app's options, unless one is there. */
const arrives = (ms: number) => `<script>
  addEventListener('load', () => setTimeout(() => {
    const script = document.createElement('script');
    script.src = '/client.js';
    script.onload = () => { if (!('__xray' in window)) __xrayClient.start({ hotkeys: [], axisMinTokens: 2 }) };
    document.head.append(script);
  }, ${ms}));
</script>`;

const page = (head: string, body: string) =>
  `<!doctype html><html><head><style>${CSS}</style>${head}</head><body>${body}</body></html>`;
const CARD = '<p class="card">a</p>';
const STAMPED = '<p class="card" data-xray-src="src/Card.tsx:3:5">a</p>';

const QR = '<div class="card qr" data-xray-src="src/Qr.tsx:3:5">q<b style="color: #ffffff">r</b></div>';
const withIgnore = arrives(0).replace('axisMinTokens: 2', "ignore: ['.qr', '..bad']");

const PAGES: Record<string, string> = {
  '/plain': page('', CARD),
  '/late': page(arrives(300), CARD),
  '/late-stamped': page(arrives(1800), STAMPED),
  '/never-stamped': page('', STAMPED),
  '/qr': page('', CARD + QR),
  '/qr-attribute': page('', CARD + QR.replace('<div', '<div data-xray-ignore="must stay white"')),
  '/qr-option': page(withIgnore, CARD + QR),
  '/three': page('', `${CARD}<p class="card two">b</p><i style="color: #ffffff">c</i>`),
};

describe.skipIf(!chromium)('xray record, in a real browser', () => {
  let server: Server;
  let origin: string;
  let scratch: string;

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'xray-record-'));
    server = createServer((request, response) => {
      const html = PAGES[request.url!];
      if (html) response.writeHead(200, { 'content-type': 'text/html' }).end(html);
      else if (request.url === '/client.js') {
        response.writeHead(200, { 'content-type': 'text/javascript' }).end(readFileSync(dist('client.js')));
      } else response.writeHead(404).end();
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server?.close();
    rmSync(scratch, { recursive: true, force: true });
  });

  const xray = (path: string, ...args: string[]) => {
    const { NO_COLOR: _n, FORCE_COLOR: _f, XRAY_DEBUG: _d, ...env } = process.env;
    return new Promise<{ status: number; stdout: string; stderr: string }>((done) => {
      execFile(
        process.execPath,
        [dist('cli/main.js'), 'record', `${origin}${path}`, ...args],
        { env },
        (error, stdout, stderr) => done({ status: error ? Number(error.code) : 0, stdout, stderr }),
      );
    });
  };
  const record = async (path: string, ...args: string[]) =>
    JSON.parse((await xray(path, '--format', 'json', ...args)).stdout) as Recording;

  describe('which client does the sweep', () => {
    it.each(['/late', '/late-stamped'])('waits for one the page loads after its load event: %s', async (path) => {
      const recording = await record(path);
      expect(recording.client).toBe('page');
      // Only the page's own options make this an axis.
      expect(recording.axes.map((a) => a.name)).toEqual(['dark']);
      expect(recording.findings.map((f) => f.kind)).toEqual(['variant-locked', 'variant-locked']);
      expect(recording.warnings).toEqual([]);
    }, 30_000);

    it('brings its own to a page that never loads one', async () => {
      const recording = await record('/plain');
      expect(recording.client).toBe('injected');
      expect(recording.findings.map((f) => f.kind)).toEqual(['literal', 'literal']);
      expect(recording.warnings).toEqual([]);
    }, 30_000);

    it('says so when a page set up for xray never loads its client', async () => {
      const recording = await record('/never-stamped');
      expect(recording.client).toBe('injected');
      expect(recording.warnings).toEqual([expect.stringContaining('its own client did not load')]);
    }, 30_000);

    it('names the client with --debug, on stderr', async () => {
      const late = await xray('/late', '--debug');
      expect(late.stderr).toContain("used the page's own client");
      expect(late.stdout).not.toContain('client');
      expect((await xray('/plain', '--debug')).stderr).toContain('used its own client');
      expect((await xray('/plain')).stderr).toBe('');
    }, 30_000);
  });

  describe('a sweep that hits the element cap', () => {
    const capped = ['--max-elements', '2'];
    let baseline: string;

    beforeAll(async () => {
      baseline = join(scratch, 'baseline.json');
      expect((await xray('/three', '--baseline', baseline, '--update-baseline')).status).toBe(0);
    }, 30_000);

    it('calls nothing fixed, and warns', async () => {
      const text = await xray('/three', ...capped, '--baseline', baseline);
      expect(text.status).toBe(0);
      expect(text.stdout).not.toContain('Fixed');
      expect(text.stdout).toContain('only part of the page');
      expect(text.stderr).toContain('--max-elements');

      const json = JSON.parse(
        (await xray('/three', ...capped, '--baseline', baseline, '--format', 'json')).stdout,
      ) as JsonDiff;
      expect(json).toMatchObject({ client: 'injected', truncated: true, failed: false, removed: [] });
      expect(json.warnings).toEqual([expect.stringContaining('--max-elements')]);

      // The same page swept whole, so the cap is what made the difference.
      const whole = await xray('/three', '--baseline', baseline);
      expect(whole).toMatchObject({ status: 0, stderr: '' });
      expect(whole.stdout).toBe('No change against the baseline (3 findings).\n');
      // And a finding that really has gone is still called fixed.
      expect((await xray('/plain', '--baseline', baseline)).stdout).toContain('Fixed (1)');
    }, 60_000);

    it('still fails on a new finding in the part it saw', async () => {
      const empty = join(scratch, 'empty.json');
      writeFileSync(empty, JSON.stringify({ ...JSON.parse(readFileSync(baseline, 'utf8')), findings: [] }));
      const { status } = await xray('/three', ...capped, '--baseline', empty, '--fail-on', 'low');
      expect(status).toBe(1);
    }, 30_000);

    it('refuses to become the baseline', async () => {
      const before = readFileSync(baseline, 'utf8');
      const fresh = join(scratch, 'fresh.json');
      for (const format of ['text', 'json', 'github']) {
        for (const path of [baseline, fresh]) {
          const run = await xray('/three', ...capped, '--baseline', path, '--update-baseline', '--format', format);
          expect(run).toMatchObject({ status: 2, stdout: '' });
          expect(run.stderr).toMatch(/not written[^]*--max-elements/);
        }
      }
      expect(readFileSync(baseline, 'utf8')).toBe(before);
      expect(existsSync(fresh)).toBe(false);
    }, 60_000);
  });

  describe('elements the page says to ignore', () => {
    it.each([
      ['/qr-attribute', 'data-xray-ignore', 'must stay white'],
      ['/qr-option', 'ignore option', '.qr'],
    ])('are left out, counted and never called fixed: %s', async (path, by, why) => {
      const baseline = join(scratch, `ignore-${by.replaceAll(' ', '-')}.json`);
      expect((await xray('/qr', '--baseline', baseline, '--update-baseline')).status).toBe(0);

      const recording = await record(path);
      expect(recording.findings.map((f) => f.file)).toEqual([null, null]);
      expect(recording.ignored).toMatchObject({ elements: 1, by: [{ by, file: 'src/Qr.tsx', line: 3, example: 'div.card.qr' }] });

      const text = await xray(path, '--baseline', baseline, '--debug');
      expect(text.status).toBe(0);
      expect(text.stdout).toContain(`1 element ignored (${by})`);
      expect(text.stdout).toContain('ignored or fixed');
      expect(text.stdout).not.toContain('Fixed');
      expect(text.stderr).toContain(`debug: ignored div.card.qr at src/Qr.tsx:3: ${by} (${why})`);

      // The other way about: a new one does not fail CI, and without the ignore it does.
      const clean = join(scratch, `clean-${by.replaceAll(' ', '-')}.json`);
      expect((await xray('/plain', '--baseline', clean, '--update-baseline')).status).toBe(0);
      expect((await xray(path, '--baseline', clean, '--fail-on', 'low')).status).toBe(0);
      expect((await xray('/qr', '--baseline', clean, '--fail-on', 'low')).status).toBe(1);
    }, 90_000);
  });
});
