/**
 * What the browser tests share: a Chromium that may not be there, a page on a real
 * origin, and the engine's modules bundled from source for the parts the `Xray` class does
 * not expose.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import type { Browser, Page } from 'playwright';

const CLIENT = fileURLToPath(new URL('../dist/client.js', import.meta.url));

/** Null when Chromium cannot launch, unless XRAY_REQUIRE_BROWSER says that is an error. */
export async function findChromium() {
  try {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ headless: true });
    await browser.close();
    return chromium;
  } catch (error) {
    if (process.env.XRAY_REQUIRE_BROWSER) {
      throw new Error(
        `XRAY_REQUIRE_BROWSER is set but Chromium could not launch, so this file would have ` +
          `checked nothing. Run \`pnpm exec playwright install chromium\`.\n${String(error)}`,
      );
    }
    return null;
  }
}

/** `src/client/record.ts` as a script that sets `window.__xrayRecord`. */
export const bundleRecord = () => bundle('record', '__xrayRecord');

/** `src/client/cssom.ts` as a script that sets `window.__xrayCssom`. */
export const bundleCssom = () => bundle('cssom', '__xrayCssom');

async function bundle(module: string, globalName: string): Promise<string> {
  const { outputFiles } = await esbuild.build({
    stdin: {
      contents: `export * from './src/client/${module}.ts';`,
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'iife',
    globalName,
    target: 'es2022',
  });
  return outputFiles[0]!.text;
}

/** A fresh page showing `html`, with xray running and no hotkeys bound. */
export async function openPage(
  browser: Browser,
  html: string,
  scripts: string[] = [],
  { colorScheme, files = {}, ignore }: { colorScheme?: 'light' | 'dark'; files?: Record<string, string>; ignore?: string[] } = {},
): Promise<Page> {
  const page = await browser.newPage({ colorScheme });
  // Stylesheets by URL. One on any other host is cross-origin, and so unreadable unless
  // its `<link>` says `crossorigin`.
  for (const [url, body] of Object.entries(files)) {
    await page.route(url, (route) => route.fulfill({ status: 200, contentType: 'text/css', headers: { 'access-control-allow-origin': '*' }, body }));
  }
  // A real origin: reading `cssRules` off a sheet with an opaque one throws, which would
  // test the unreadable-stylesheet path instead of the one meant.
  await page.route('http://xray.test/**', (route) => {
    if (files[route.request().url()] !== undefined) return route.fallback();
    const { pathname } = new URL(route.request().url());
    return pathname === '/'
      ? route.fulfill({ status: 200, contentType: 'text/html', body: html })
      : route.fulfill({ status: 404, body: '' });
  });
  await page.goto('http://xray.test/');
  for (const content of [readFileSync(CLIENT, 'utf8'), ...scripts]) await page.addScriptTag({ content });
  await page.evaluate((ignore) => window.__xrayClient.start({ hotkeys: [], ...(ignore ? { ignore } : {}) }), ignore);
  return page;
}

declare global {
  interface Window {
    __xrayClient: { start(config: { hotkeys: string[]; axes?: string[][]; axisMinTokens?: number; ignore?: string[] }): unknown };
    __xrayRecord: typeof import('../src/client/record');
    __xrayCssom: typeof import('../src/client/cssom');
  }
}
