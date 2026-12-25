/**
 * The overlay on the part of the page that can be seen.
 *
 * On a phone that is not what `position: fixed` goes by. A page a little wider than the screen
 * gets a layout viewport to match, taller as well as wider, and pinching in shows a part of it.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContextOptions, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { findChromium } from './browser';

const CLIENT = fileURLToPath(new URL('../dist/client.js', import.meta.url));
const chromium = await findChromium();

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const DESKTOP = { viewport: { width: 1440, height: 900 } };

const wide = (width: number) => `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>
  :root { --gap: 8px; } body { margin: 0; } p { margin: 0; height: 40px; }
  .wide { width: ${width}px; height: 40px; background: rgb(1, 2, 3); }
  .low { padding: 9px; margin-top: 600px; }
  .rest { height: 1500px; }
</style></head><body><div class="wide">wide</div><p id="x" style="padding: 9px">text</p><p class="low">low</p><div class="rest"></div></body></html>`;

vi.setConfig({ testTimeout: 20_000 });

describe.skipIf(!chromium)('the overlay and the visible viewport', () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await chromium!.launch({ headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });
  afterEach(async () => {
    await page?.context().close();
  });

  const open = async (options: BrowserContextOptions, width: number, before?: () => void) => {
    page = await (await browser.newContext(options)).newPage();
    if (before) await page.addInitScript(before);
    await page.route('http://xray.test/', (route) => route.fulfill({ contentType: 'text/html', body: wide(width) }));
    await page.goto('http://xray.test/');
    await page.addScriptTag({ content: readFileSync(CLIENT, 'utf8') });
    await page.evaluate(() => window.__xrayClient.start({ hotkeys: [] }));
    await page.evaluate(() => window.__xray!.start());
    await page.locator('.toolbar[data-scan="done"]').waitFor();
  };
  const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  /** Where a part of the overlay is on the glass, which is `width` by `height` whatever the zoom. */
  const onScreen = (selector: string) =>
    page.evaluate((s) => {
      const rect = document.querySelector('[data-xray="overlay"]')!.shadowRoot!.querySelector(s)!.getBoundingClientRect();
      const { offsetLeft, offsetTop, scale } = visualViewport!;
      const round = (n: number) => Math.round(n * 10) / 10;
      return {
        left: round((rect.left - offsetLeft) * scale), top: round((rect.top - offsetTop) * scale),
        right: round((rect.right - offsetLeft) * scale), bottom: round((rect.bottom - offsetTop) * scale),
      };
    }, selector);
  const expectOnScreen = async (...selectors: string[]) => {
    const { width, height } = page.viewportSize()!;
    for (const selector of selectors) {
      const { left, top, right, bottom } = await onScreen(selector);
      expect([selector, left >= 0, top >= 0, right <= width, bottom <= height, right > left], JSON.stringify({ left, top, right, bottom })).toEqual([
        selector, true, true, true, true, true,
      ]);
    }
  };
  const tap = async (selector: string) => {
    const { left, right, top, bottom } = await onScreen(selector);
    // Emulated touches are given in the page's pixels, from the corner of what can be seen.
    const scale = await page.evaluate(() => visualViewport!.scale);
    await page.touchscreen.tap((left + right) / 2 / scale, (top + bottom) / 2 / scale);
    await frames();
  };
  const zoom = async (pageScaleFactor: number) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor });
    await page.waitForFunction((s) => Math.abs(visualViewport!.scale - s) < 0.01, pageScaleFactor);
    await frames();
    return cdp;
  };

  for (const width of [390, 423, 700]) {
    it(`has every control on a 390px screen when the page is ${width}px wide`, async () => {
      await open(PHONE, width);
      await expectOnScreen('.toolbar', '[aria-label="Exit xray"]', '.totals');
      const bar = await onScreen('.toolbar');
      expect([bar.left, 390 - bar.right, 844 - bar.bottom]).toEqual([12, 12, 12]);
      await page.evaluate(() => window.__xray!.pin(document.querySelector('#x')!));
      await expectOnScreen('.panel', '.toolbar');
      expect((await onScreen('.panel')).bottom).toBeLessThan((await onScreen('.toolbar')).top);
      await page.evaluate(() => window.__xray!.unpin());
      await tap('.totals');
      await expectOnScreen('.list', '.toolbar');
      expect((await onScreen('.list')).bottom).toBeLessThan((await onScreen('.toolbar')).top);
      await tap('.list .entry');
      await expectOnScreen('.panel', '.toolbar');
      await tap('[aria-label="Exit xray"]');
      expect(await page.evaluate(() => window.__xray!.active)).toBe(false);
    });
  }

  it('stays put and the same size on the glass while the page is pinched and panned', async () => {
    await open(PHONE, 390);
    await page.evaluate(() => window.__xray!.pin(document.querySelector('#x')!));
    const before = [await onScreen('.toolbar'), await onScreen('.panel')];
    const near = async () => {
      const after = [await onScreen('.toolbar'), await onScreen('.panel')];
      for (const [i, was] of before.entries()) {
        for (const side of ['left', 'top', 'right', 'bottom'] as const) expect(Math.abs(after[i]![side] - was[side]), side).toBeLessThan(2);
      }
    };
    const cdp = await zoom(3);
    expect(await page.evaluate(() => visualViewport!.width)).toBeCloseTo(130, 0);
    await near();
    // Panned, which moves what can be seen and not the page.
    const finger = (type: 'touchStart' | 'touchMove', by: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: [{ x: 100 - by * 5, y: 80 - by * 3 }] });
    await finger('touchStart', 0);
    for (let by = 1; by < 9; by++) await finger('touchMove', by);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForFunction(() => visualViewport!.offsetLeft > 10);
    // A flick runs on for a while after the finger has gone.
    await page.waitForFunction(() => new Promise((r) => { const { offsetLeft } = visualViewport!; setTimeout(() => r(visualViewport!.offsetLeft === offsetLeft), 100); }));
    await frames();
    await near();
    // The outline goes with the element, not with the glass.
    const [outline, element] = await page.evaluate(() => {
      const at = (el: Element) => { const { left, top } = el.getBoundingClientRect(); return [Math.round(left), Math.round(top)]; };
      return [at(document.querySelector('[data-xray="overlay"]')!.shadowRoot!.querySelector('.box')!), at(document.querySelector('#x')!)];
    });
    expect(outline).toEqual(element);

    await tap('.panel .close');
    await tap('.totals');
    await expectOnScreen('.list', '.toolbar');
    await tap('[aria-label="Exit xray"]');
    expect(await page.evaluate(() => window.__xray!.active)).toBe(false);
  });

  it('comes up over a keyboard', async () => {
    await open(PHONE, 390, () => {
      let height = 0;
      const real = Object.getOwnPropertyDescriptor(VisualViewport.prototype, 'height')!.get!;
      Object.defineProperty(VisualViewport.prototype, 'height', { get() { return height || real.call(this); } });
      (window as never as { keyboard(h: number): void }).keyboard = (h) => {
        height = h;
        visualViewport!.dispatchEvent(new Event('resize'));
      };
    });
    await page.evaluate(() => (window as never as { keyboard(h: number): void }).keyboard(500));
    await frames();
    expect((await onScreen('.toolbar')).bottom).toBe(488);
    await page.evaluate(() => (window as never as { keyboard(h: number): void }).keyboard(0));
    await frames();
    expect((await onScreen('.toolbar')).bottom).toBe(832);
  });

  it('is where it was on a desktop, with a visual viewport or without', async () => {
    const parts = async () => {
      await page.evaluate(() => window.__xray!.pin(document.querySelector('.low')!));
      await page.locator('.totals').click();
      await page.locator('.list .entry').first().waitFor();
      return [await box('.toolbar'), await box('.panel'), await box('.list')];
    };
    const box = async (selector: string) => {
      const { x, y, width, height } = (await page.locator(selector).boundingBox())!;
      return [x, y, width, height].map(Math.round);
    };
    await open(DESKTOP, 390);
    const [bar, panel, list] = await parts();
    expect(bar![0]! * 2 + bar![2]!).toBeCloseTo(1440, -1);
    expect(bar![1]! + bar![3]!).toBe(888);
    expect(list![0]! + list![2]!).toBe(1428);
    await page.context().close();
    await open(DESKTOP, 390, () => Object.defineProperty(window, 'visualViewport', { value: null }));
    expect(await parts()).toEqual([bar, panel, list]);
  });

  it('stops listening to the visual viewport on exit, and starts on starting', async () => {
    await open(DESKTOP, 390, () => {
      const live: string[] = ((window as never as { live: string[] }).live = []);
      const { addEventListener: add, removeEventListener: remove } = EventTarget.prototype;
      EventTarget.prototype.addEventListener = function (type: string, fn: never, o: never) {
        if (this === visualViewport) live.push(type);
        return add.call(this, type, fn, o);
      };
      EventTarget.prototype.removeEventListener = function (type: string, fn: never, o: never) {
        if (this === visualViewport && live.includes(type)) live.splice(live.indexOf(type), 1);
        return remove.call(this, type, fn, o);
      };
    });
    const live = () => page.evaluate(() => [...(window as never as { live: string[] }).live].sort());
    expect(await live()).toEqual(['resize', 'scroll']);
    await page.evaluate(() => window.__xray!.stop());
    expect(await live()).toEqual([]);
    await page.evaluate(() => (window.__xray!.start(), window.__xray!.stop()));
    expect(await live()).toEqual([]);
  });
});
