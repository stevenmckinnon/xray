/**
 * The Vite plugin in a real dev server, with a real page loaded from it.
 *
 * `dist/` rather than `src/`, because the plugin reads the built client from beside itself.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { build, createLogger, createServer, type InlineConfig, type ViteDevServer } from 'vite';
import { findChromium } from './browser';

const PLUGIN = new URL('../dist/index.js', import.meta.url).href;
const chromium = await findChromium();

const PAGE = {
  'index.html': '<!doctype html><div id="root"></div><script type="module" src="./src/main.jsx"></script>',
  'src/main.jsx': [
    `import './a.css';`,
    `const h = (tag, props, ...children) => {`,
    `  const el = document.createElement(tag);`,
    `  for (const [key, value] of Object.entries(props ?? {})) el.setAttribute(key, value);`,
    `  el.append(...children);`,
    `  return el;`,
    `};`,
    `document.getElementById('root').append(<button class="b">Press</button>);`,
  ].join('\n'),
  'src/a.css': ':root { --gap: 8px; } .b { padding: 8px; }',
};

let dir: string;
let browser: Browser;
let server: ViteDevServer | undefined;
let page: Page | undefined;
let logged: string[];

const write = (files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
};

const config = async (over: InlineConfig, files: Record<string, string> = PAGE): Promise<InlineConfig> => {
  // The real path, because Vite resolves links and a stamp is relative to the root.
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'xray-vite-')));
  write(files);
  const { default: xray } = await import(PLUGIN);
  const customLogger = createLogger('silent');
  logged = [];
  customLogger.info = (message) => void logged.push(message);
  return {
    root: dir,
    configFile: false,
    cacheDir: join(dir, '.vite'),
    customLogger,
    esbuild: { jsxFactory: 'h' },
    plugins: [xray()],
    ...over,
  };
};

const serve = async (over: InlineConfig = {}, files?: Record<string, string>) => {
  server = await createServer(await config({ server: { host: '127.0.0.1' }, ...over }, files));
  await server.listen();
  return `http://127.0.0.1:${(server.httpServer!.address() as AddressInfo).port}`;
};

const banner = () => logged.filter((line) => line.includes('xray')).length;

afterEach(async () => {
  await page?.close();
  await server?.close();
  page = server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!chromium)('in a page Vite serves', { timeout: 30_000 }, () => {
  beforeAll(async () => {
    browser = await chromium!.launch();
  });
  afterAll(() => browser?.close());

  const visit = async (url: string) => {
    page = await browser.newPage();
    const missing: string[] = [];
    page.on('response', (r) => {
      if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) missing.push(new URL(r.url()).pathname);
    });
    await page.goto(url);
    await page.waitForSelector('.b');
    await page.waitForLoadState('networkidle');
    return missing;
  };

  it('can tell a stylesheet of a dependency from the app\'s own', async () => {
    const origin = await serve({}, {
      ...PAGE,
      'node_modules/kit/package.json': '{ "name": "kit", "version": "1.0.0" }',
      'node_modules/kit/kit.css': ':root { --kit-gap: 8px } .b { font-size: var(--kit-size) }',
      'src/own.css': '.b { color: var(--colr-primary) }',
      'extra.html': '<!doctype html><p class="b">x</p><script type="module">import "kit/kit.css"; import "/src/own.css";</script>',
    });
    await visit(`${origin}/extra.html`);
    const findings = () => page!.evaluate(() => {
      const xray = (window as any).__xray;
      return Object.fromEntries(xray.inspect(document.querySelector('.b')).findings.map((f: any) => [f.prop, f.severity]));
    });
    await expect.poll(findings).toMatchObject({ 'font-size': 'low', color: 'high' });
  });

  it('hands `ignore` to the client', async () => {
    const { default: xray } = await import(PLUGIN);
    const origin = await serve({ plugins: [xray({ ignore: ['.b'] })] });
    await visit(origin);
    const seen = await page!.evaluate(() => {
      const xray = (window as any).__xray;
      return { ignored: xray.inspect(document.querySelector('.b')).ignored, findings: xray.record({ minSeverity: 'ok' }).findings };
    });
    expect(seen).toEqual({ ignored: { by: 'ignore option', selector: '.b', reason: null, on: 'button.b' }, findings: [] });
  });

  it.each([
    ['/', '/'],
    ['/app/', '/app/'],
    ['/app', '/app/'],
    ['./', '/'],
    ['', '/'],
    ['https://cdn.example.com/assets/', '/assets/'],
  ])('loads the client and opens the editor with base %j', async (base, path) => {
    const origin = await serve({ base });
    expect(await visit(origin + path)).toEqual([]);
    expect(await page!.evaluate(() => typeof (window as any).__xray)).toBe('object');
    expect(banner()).toBe(1);

    // Vite's own answer to a request with no file. A 404 or the index.html fallback would
    // mean the path is one it does not serve. Asked without a file so no editor opens.
    expect((await fetch(`${origin}${path}__open-in-editor`)).status).toBe(500);

    const asked: string[] = [];
    await page!.route('**/__open-in-editor*', (route) => {
      asked.push(route.request().url());
      return route.fulfill({ status: 200, body: '' });
    });
    await page!.evaluate(() => (window as any).__xray.start());
    await page!.click('.b');
    await page!.locator('.src').click();
    await page!.locator('.src[data-done]').waitFor();
    expect(asked).toEqual([`${origin}${path}__open-in-editor?file=${encodeURIComponent('src/main.jsx:8:40')}`]);
  });

  describe('a CSS update', () => {
    /** Counts reads of any stylesheet's rules from here on. */
    const watchReads = () =>
      page!.evaluate(() => {
        const w = window as any;
        w.reads = 0;
        const { get } = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'cssRules')!;
        Object.defineProperty(CSSStyleSheet.prototype, 'cssRules', {
          configurable: true,
          get() {
            w.reads++;
            return get!.call(this);
          },
        });
      });
    const reads = () => page!.evaluate(() => (window as any).reads as number);
    const edit = async (gap: number) => {
      write({ 'src/a.css': `:root { --gap: ${gap}px; } .b { padding: ${gap}px; }` });
      await page!.waitForFunction(
        (want) => getComputedStyle(document.querySelector('.b')!).paddingTop === want,
        `${gap}px`,
      );
      // `vite:afterUpdate` follows the update that was just seen.
      await page!.waitForTimeout(100);
    };
    const matched = () =>
      page!.evaluate(() => {
        const { findings } = (window as any).__xray.inspect(document.querySelector('.b'));
        const padding = findings.find((f: { prop: string }) => f.prop.startsWith('padding'));
        return [padding.computed, ...padding.tokens];
      });

    it('is not read while xray is inactive, and is once it starts', async () => {
      await visit(await serve());
      await watchReads();
      await edit(12);
      await edit(16);
      expect(await reads()).toBe(0);
      await page!.evaluate(() => (window as any).__xray.start());
      expect(await reads()).toBeGreaterThan(0);
      expect(await matched()).toEqual(['16px', '--gap']);
    });

    it('is not read after an exit, and the console still gets the new values', async () => {
      await visit(await serve());
      expect(await matched()).toEqual(['8px', '--gap']);
      await page!.evaluate(() => {
        (window as any).__xray.start();
        (window as any).__xray.stop();
      });
      await watchReads();
      await edit(12);
      expect(await reads()).toBe(0);
      expect(await matched()).toEqual(['12px', '--gap']);
    });

    it('is read straight away while xray is active', async () => {
      await visit(await serve());
      await page!.evaluate(() => (window as any).__xray.start());
      await watchReads();
      await edit(12);
      expect(await reads()).toBeGreaterThan(0);
      expect(await matched()).toEqual(['12px', '--gap']);
    });

    it('stops a sweep that is reading the old values', async () => {
      await visit(await serve());
      const ended = await page!.evaluate(() => {
        const { __xray } = window as any;
        const sweep = __xray.recordAsync({ sliceMs: 0 }).then(() => 'finished', (error: Error) => error.name);
        __xray.invalidate();
        return sweep;
      });
      expect(ended).toBe('AbortError');
    });

    it('reaches the client through its public method only', async () => {
      await visit(await serve());
      await page!.evaluate(() => {
        const w = window as any;
        w.calls = 0;
        w.__xray = { invalidate: () => w.calls++ };
      });
      await edit(12);
      expect(await page!.evaluate(() => (window as any).calls)).toBe(1);
    });
  });
});

describe('the banner', () => {
  it('is not printed for a page xray is never put into', async () => {
    const { 'index.html': _, ...files } = PAGE;
    await serve({}, files);
    expect(banner()).toBe(0);
  });

  it('waits for the framework to ask, when Vite does not serve the page', async () => {
    await serve({ appType: 'custom' });
    expect(banner()).toBe(0);
    await server!.transformIndexHtml('/', '<html><head></head></html>');
    await server!.transformIndexHtml('/', '<html><head></head></html>');
    expect(banner()).toBe(1);
  });
});

it('puts nothing in a production build', async () => {
  const result = await build(await config({ build: { write: false, minify: false } }));
  const { output } = result as { output: { type: string; code?: string; source?: unknown }[] };
  const text = output.map((file) => file.code ?? String(file.source)).join('\n');
  expect(text).toContain('Press');
  expect(text).not.toMatch(/xray/i);
});
