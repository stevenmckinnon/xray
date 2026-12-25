/**
 * `xray record` against pages that cannot be checked: an error page, and one that never
 * answers. Neither may look like a pass, and neither may become a baseline.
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
import { findChromium } from './browser';

const chromium = await findChromium();
const main = fileURLToPath(new URL('../dist/cli/main.js', import.meta.url));
const FORMATS = ['text', 'json', 'github'];

const page = (body: string) =>
  `<!doctype html><html><head><style>:root { --surface: #ffffff } .card { background-color: #ffffff }</style></head><body>${body}</body></html>`;
const CARD = '<p class="card">a</p>';
/** Starts once the load event is over, and keeps the main thread for `ms`. */
const blocks = (ms: string) =>
  `<script>addEventListener('load', () => setTimeout(() => { const end = Date.now() + ${ms}; while (Date.now() < end); }, 0))</script>`;

const PAGES: Record<string, { status?: number; location?: string; html?: string }> = {
  '/ok': { html: page(CARD) },
  '/500': { status: 500, html: page('<h1>Broken</h1>') },
  '/404': { status: 404, html: page('<h1>Nothing here</h1>') },
  '/to-ok': { status: 302, location: '/ok' },
  '/to-500': { status: 302, location: '/500' },
  '/script-to-500': { html: page(`${CARD}<script>addEventListener('load', () => setTimeout(() => { location.href = '/500' }, 200))</script>`) },
  '/stuck': { html: page(CARD + blocks('Infinity')) },
  '/slow': { html: page(CARD + blocks('1000')) },
};

describe.skipIf(!chromium)('xray record, on a page it cannot check', () => {
  let server: Server;
  let origin: string;
  let scratch: string;
  let baseline: string;

  const xray = (path: string, ...args: string[]) => {
    const { NO_COLOR: _n, FORCE_COLOR: _f, XRAY_DEBUG: _d, ...env } = process.env;
    return new Promise<{ status: number; stdout: string; stderr: string }>((done) => {
      execFile(process.execPath, [main, 'record', `${origin}${path}`, ...args], { env, timeout: 60_000 }, (error, stdout, stderr) =>
        done({ status: error ? Number(error.code) : 0, stdout, stderr }),
      );
    });
  };

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'xray-broken-'));
    server = createServer((request, response) => {
      const { status = 200, location, html } = PAGES[request.url!] ?? { status: 404 };
      response.writeHead(status, { 'content-type': 'text/html', ...(location ? { location } : {}) }).end(html);
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    baseline = join(scratch, 'baseline.json');
    expect((await xray('/ok', '--baseline', baseline, '--update-baseline')).status).toBe(0);
  }, 30_000);
  afterAll(() => {
    server?.close();
    rmSync(scratch, { recursive: true, force: true });
  });

  describe('an HTTP error', () => {
    it.each(FORMATS)('exits 2 and names the status and the url: %s', async (format) => {
      for (const status of [404, 500]) {
        const run = await xray(`/${status}`, '--baseline', baseline, '--format', format);
        expect(run).toMatchObject({ status: 2, stdout: '' });
        expect(run.stderr).toBe(
          `xray: ${origin}/${status} answered with HTTP ${status}, so the page was not checked.\n` +
            'Fix the page or the url, or pass --allow-http-errors to sweep the error page.\n',
        );
      }
    }, 60_000);

    it('exits 2 without a baseline as well', async () => {
      expect(await xray('/500')).toMatchObject({ status: 2, stdout: '' });
    }, 30_000);

    it.each(FORMATS)('never writes a file: %s', async (format) => {
      const before = readFileSync(baseline, 'utf8');
      const fresh = join(scratch, `fresh-${format}.json`);
      const out = join(scratch, `out-${format}.json`);
      for (const path of [baseline, fresh]) {
        const run = await xray('/500', '--baseline', path, '--update-baseline', '--out', out, '--format', format);
        expect(run).toMatchObject({ status: 2, stdout: '' });
      }
      expect(readFileSync(baseline, 'utf8')).toBe(before);
      expect(existsSync(fresh)).toBe(false);
      expect(existsSync(out)).toBe(false);
    }, 60_000);

    it.each(FORMATS)('sweeps it, with a warning, under --allow-http-errors: %s', async (format) => {
      const run = await xray('/500', '--allow-http-errors', '--baseline', baseline, '--format', format);
      expect(run.status).toBe(0);
      const warning = 'answered with HTTP 500';
      if (format === 'json') {
        expect((JSON.parse(run.stdout) as JsonDiff).warnings).toEqual([expect.stringContaining(warning)]);
      } else expect(run.stderr).toContain(warning);

      const path = join(scratch, `allowed-${format}.json`);
      const update = await xray('/500', '--allow-http-errors', '--baseline', path, '--update-baseline', '--format', format);
      expect(update.status).toBe(0);
      expect(existsSync(path)).toBe(true);
    }, 60_000);

    it.each(FORMATS)('judges a redirect by where it ends: %s', async (format) => {
      expect(await xray('/to-ok', '--baseline', baseline, '--format', format)).toMatchObject({ status: 0, stderr: format === 'github' ? expect.any(String) : '' });
      const broken = await xray('/to-500', '--baseline', baseline, '--format', format);
      expect(broken).toMatchObject({ status: 2, stdout: '' });
      expect(broken.stderr).toContain(`${origin}/500 (from ${origin}/to-500) answered with HTTP 500`);
    }, 60_000);

    it('notices one the page moves to by itself', async () => {
      const run = await xray('/script-to-500', '--baseline', baseline);
      expect(run).toMatchObject({ status: 2, stdout: '' });
      expect(run.stderr).toContain('answered with HTTP 500');
    }, 30_000);
  });

  describe('a page that keeps its main thread', () => {
    it('gives up on one that never lets go, and says at which stage', async () => {
      const started = Date.now();
      const run = await xray('/stuck', '--timeout', '1000', '--baseline', baseline);
      expect(run).toMatchObject({ status: 2, stdout: '' });
      expect(run.stderr).toMatch(/^xray: .*\/stuck stopped responding after it loaded.*6000ms/);
      expect(run.stderr).toContain('--timeout');
      expect(Date.now() - started).toBeLessThan(20_000);
    }, 40_000);

    it('waits for one that lets go after a second', async () => {
      expect(await xray('/slow', '--timeout', '1000', '--baseline', baseline)).toMatchObject({
        status: 0,
        stdout: 'No change against the baseline (1 findings).\n',
        stderr: '',
      });
    }, 30_000);
  });

  it('warns that a baseline from part of a page is one, in every format', async () => {
    const partial = join(scratch, 'partial.json');
    const saved = JSON.parse(readFileSync(baseline, 'utf8'));
    saved.scanned.truncated = true;
    writeFileSync(partial, JSON.stringify(saved));
    for (const format of FORMATS) {
      const run = await xray('/ok', '--baseline', partial, '--format', format);
      expect(run.status).toBe(0);
      expect(format === 'json' ? run.stdout : run.stderr).toContain('recorded from only part of the page');
    }
  }, 60_000);
});
