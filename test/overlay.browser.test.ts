/**
 * The overlay as a person uses it: pointer, keyboard, touch and clipboard, driven
 * through a real browser against `dist/client.js`.
 *
 * Skipped without Chromium unless `XRAY_REQUIRE_BROWSER` is set, for the reason
 * given in `probe-safety.browser.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContextOptions, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const CLIENT = fileURLToPath(new URL('../dist/client.js', import.meta.url));

const chromium = await (async () => {
  try {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ headless: true });
    await browser.close();
    return chromium;
  } catch (error) {
    if (process.env.XRAY_REQUIRE_BROWSER) throw error;
    return null;
  }
})();

/** Localhost is a secure context, so the async clipboard exists. The other origin is not. */
const SECURE = 'http://localhost:4999/';
const INSECURE = 'http://xray.test/';

/** Enough tokens at 8px that the old panel would have said "+N" and stopped there. */
const FIXTURE = `<!doctype html>
<html><head><meta name="viewport" content="width=device-width"><style>
  :root { --brand: rgb(10, 90, 200); --text-muted: rgb(90, 90, 90); }
  [data-density='high'] { --space-100: 4px; --space-200: 8px; --space-300: 12px; --size-100: 20px; }
  [data-density='medium'] { --space-100: 8px; --space-200: 16px; --space-300: 24px; --size-100: 28px; }
  :root { --space-a: 8px; --space-b: 8px; --space-c: 8px; --space-d: 8px; --space-e: 8px; --space-f: 8px; }
  .dark { --bg: rgb(20, 20, 20); --fg: rgb(250, 250, 250); --line: rgb(60, 60, 60); }
  :root { --bg: rgb(255, 255, 255); --fg: rgb(10, 10, 10); --line: rgb(200, 200, 200); }
  body { margin: 0; font: 16px/1.5 sans-serif; }
  .row { display: flex; flex-wrap: wrap; gap: 40px; padding: 20px; }
  button.a { padding: 8px; height: 28px; color: rgb(10, 90, 200); background-color: var(--bg); border: 0; }
  button.b { padding: 9px; border: 0; }
  .ok { background-color: var(--bg); color: var(--fg); }
  .typo { color: var(--nope); }
  .deep { position: absolute; top: 700px; left: 20px; padding: 8px; }
  .tall { height: 3000px; }
</style></head>
<body data-density="medium"><div class="dark">
  <div class="row">
    <button class="a">one</button><button class="b">two</button>
    <span class="ok">ok</span><span class="typo">typo</span><input value="text">
    <x-card></x-card>
  </div>
  <div class="deep">deep</div><div class="tall"></div>
</div>
<script>
  window.heard = [];
  for (const type of ['click', 'mousedown', 'pointerdown', 'pointerup', 'touchstart', 'focusin'])
    document.addEventListener(type, () => heard.push(type));
  const root = document.querySelector('x-card').attachShadow({ mode: 'open' });
  root.innerHTML = '<style>.in { padding: 8px }</style><p class="in">shadow</p>';
</script></body></html>`;

interface XrayWindow {
  heard: string[];
  analysed: string[];
  __xrayClient: { start(c: unknown): void };
  __xray: { start(): void; stop(): void; refresh(): void; active: boolean; inspect(el: Element): unknown };
}

// Each test here takes a second or so, and several times that on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

describe.skipIf(!chromium)('the overlay, in a real browser', () => {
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

  const open = async (
    options: BrowserContextOptions = {},
    { origin = SECURE, head = '' }: { origin?: string; head?: string } = {},
  ) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
    page = await context.newPage();
    await page.route(`${origin}**`, (route) =>
      new URL(route.request().url()).pathname === '/'
        ? route.fulfill({ contentType: 'text/html', body: FIXTURE.replace('<head>', `<head>${head}`) })
        : route.fulfill({ status: 200, body: '' }),
    );
    await page.goto(origin);
    await page.addScriptTag({ content: readFileSync(CLIENT, 'utf8') });
    await page.evaluate(() => {
      const w = window as never as XrayWindow;
      w.__xrayClient.start({ hotkeys: ['mod+shift+x'] });
      w.analysed = [];
      const inspect = w.__xray.inspect.bind(w.__xray);
      w.__xray.inspect = (el) => {
        w.analysed.push(el.className);
        return inspect(el);
      };
      w.__xray.start();
    });
  };

  const active = () => page.evaluate(() => (window as never as XrayWindow).__xray.active);
  const analysed = () => page.evaluate(() => (window as never as XrayWindow).analysed.length);
  const heard = () => page.evaluate(() => (window as never as XrayWindow).heard);
  const tag = () => page.locator('.panel .tag').textContent();
  const state = () => page.locator('.toolbar').getAttribute('data-state');
  const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
  /** Pin something by its corner, where it has no child, with the last panel out of the way. */
  const press = async (selector: string) => {
    if ((await state()) === 'pinned') await page.keyboard.press('Escape');
    await page.click(selector, { position: { x: 2, y: 2 } });
    expect(await state()).toBe('pinned');
  };
  /** The key inside our shadow root that holds focus, or null when focus is the page's. */
  const focusKey = () =>
    page.evaluate(() => {
      const el = document.querySelector('[data-xray="overlay"]')?.shadowRoot?.activeElement;
      return el instanceof HTMLElement ? (el.dataset.key ?? '') : null;
    });
  const overlaps = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
    a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

  describe('toolbar', () => {
    it('stays for as long as xray is active, and says how to leave', async () => {
      await open();
      const toolbar = page.locator('.toolbar');
      expect(await toolbar.innerText()).toContain('Inspecting');
      expect(await toolbar.innerText()).toMatch(/Ctrl\+Shift\+X/);
      // The banner it replaces was gone after 2.6 seconds.
      await page.waitForTimeout(2800);
      expect(await toolbar.isVisible()).toBe(true);

      await page.click('.a');
      expect(await toolbar.innerText()).toContain('Pinned');

      await page.getByRole('button', { name: 'Exit xray' }).click();
      expect(await active()).toBe(false);
      expect(await page.locator('[data-xray]').count()).toBe(0);
    });

    it('never overlaps the panel, on any element at any size', async () => {
      await open();
      for (const [width, height] of [[1280, 800], [1000, 420], [600, 700], [390, 844]] as const) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(120);
        for (const selector of ['.a', '.typo', '.deep', '.row', '.tall']) {
          await press(selector);
          const panel = await box('.panel');
          expect(overlaps(panel, await box('.toolbar')), `${selector} at ${width}x${height}`).toBe(false);
          expect(panel.width).toBe(Math.min(420, width - 24));
          expect(panel.y).toBeGreaterThanOrEqual(0);
        }
      }
      // Twenty presses, each a few frames and a dozen round trips to the browser.
    }, 60_000);
  });

  describe('panel', () => {
    it('is legible: 12px or larger, and 4.5:1 or better, everywhere', async () => {
      await open();
      let pairs = 0;
      for (const selector of ['.a', '.b', '.ok', '.typo', '.row', 'the page list']) {
        if (selector === 'the page list') {
          await page.locator('.toolbar[data-scan="done"]').waitFor();
          await page.locator('.totals').click();
          await page.locator('.entry').first().waitFor();
        } else {
          await press(selector);
        }
        for (const key of ['.more', '.settle']) {
          const toggle = page.locator(`${key}[aria-expanded="false"]`).first();
          if (await toggle.count()) await toggle.click();
        }
        const measured = await page.evaluate(() => {
          const root = document.querySelector('[data-xray="overlay"]')!.shadowRoot!;
          const rgb = (c: string) => c.match(/[\d.]+/g)!.map(Number);
          const luminance = (c: string) => {
            const [r, g, b] = rgb(c).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
            return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
          };
          const out: { text: string; size: number; ratio: number }[] = [];
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) {
            const text = walker.currentNode.textContent!.trim();
            const el = walker.currentNode.parentElement!;
            if (!text || !el.getClientRects().length || el.closest('.live')) continue;
            let ground: Element | null = el;
            while (ground && (rgb(getComputedStyle(ground).backgroundColor)[3] ?? 1) === 0) ground = ground.parentElement;
            const [a, b] = [luminance(getComputedStyle(el).color), luminance(getComputedStyle(ground!).backgroundColor)];
            out.push({
              text,
              size: parseFloat(getComputedStyle(el).fontSize),
              ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
            });
          }
          return out;
        });
        pairs += measured.length;
        expect(measured.filter((m) => m.size < 12 || m.ratio < 4.5)).toEqual([]);
        expect(measured.filter((m) => /[\u2013\u2014]/.test(m.text))).toEqual([]);
      }
      expect(pairs).toBeGreaterThan(50);
    });

    it('puts the worst first, folds tokenised away and shows colours', async () => {
      await open();
      await page.click('.a');
      const severities = await page.locator('.finding').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.severity));
      expect(severities[0]).toBe('high');
      expect(severities).toEqual([...severities].sort((a, b) => ['high', 'medium', 'low'].indexOf(a!) - ['high', 'medium', 'low'].indexOf(b!)));
      expect(severities).not.toContain('ok');

      await page.locator('.settle').click();
      const settled = page.locator('.finding[data-severity="ok"]');
      expect(await settled.count()).toBeGreaterThan(0);
      // Named, but not offered: the author already uses it.
      expect(await settled.first().locator('.name').textContent()).toBe('--bg');
      expect(await settled.locator('button').count()).toBe(0);

      const swatch = page.locator('.finding', { hasText: '--brand' }).locator('.row .swatch i');
      expect(await swatch.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(10, 90, 200)');
    });

    it('shows a long colour short, and keeps it long in the report', async () => {
      await open();
      const noisy = 'lab(96.52 -0.0000298023 0.0000119209)';
      await page.addStyleTag({ content: `:root { --bg: ${noisy} } .dark { --bg: lab(8.11897 0.811279 -12.254) } .c { background: ${noisy} }` });
      await page.evaluate(() => {
        document.body.insertAdjacentHTML('afterbegin', '<span class="c">c</span>');
        (window as never as XrayWindow).__xray.refresh();
      });
      await page.click('.c');
      const panel = await page.locator('.panel').innerText();
      expect(panel).toContain('lab(96.52 0 0) is --bg at base only.');
      expect(panel).toContain('lab(8.12 0.81 -12.25)');
      expect(panel).not.toContain('0.0000');
      const [finding] = await page.evaluate(
        () => ((window as never as XrayWindow).__xray.inspect(document.querySelector('.c')!) as { findings: { computed: string; message: string }[] }).findings,
      );
      expect(finding!.computed).toContain('0.0000');
      expect(finding!.message).not.toContain('0.0000');
    });

    it('does not call a missing token locked', async () => {
      await open();
      await page.click('.typo');
      expect(await page.locator('.counts').innerText()).toBe('1 missing');
      expect(await page.locator('.copy').count()).toBe(0);
    });

    it('can still switch back after an axis is set to its base variant', async () => {
      await open();
      await page.click('.a');
      await page.getByRole('button', { name: 'base', exact: true }).click();
      expect(await page.locator('.row').first().evaluate((el) => el.parentElement!.className)).toBe('');
      await page.getByRole('button', { name: 'dark', exact: true }).click();
      expect(await page.evaluate(() => document.querySelectorAll('.dark').length)).toBe(1);
    });
  });

  describe('copying', () => {
    it('puts var(--token) on the clipboard and says so', async () => {
      await open({ permissions: ['clipboard-read', 'clipboard-write'] });
      await page.click('.a');
      const padding = page.locator('.finding', { hasText: 'padding' });
      const name = await padding.locator('.token .name').textContent();
      const copy = padding.locator('.token .copy');
      await copy.click();
      await page.waitForFunction((el) => el!.textContent === 'Copied', await copy.elementHandle());
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`var(${name})`);
      expect(await page.locator('.live').textContent()).toBe(`Copied var(${name})`);
      await page.waitForFunction((el) => el!.textContent === 'Copy', await copy.elementHandle());
    });

    it('copies the code that works for a token that holds bare channels', async () => {
      await open({ permissions: ['clipboard-read', 'clipboard-write'] });
      await page.addStyleTag({
        content: `:root { --surface: 0 0% 97%; --panel: 0 0% 97% } .dark { --surface: 0 0% 7%; --panel: 0 0% 7% }
          .use { background: hsl(var(--surface)); fill: hsl(var(--panel) / 0.5) } .v3 { background: hsl(0 0% 97%) }`,
      });
      await page.evaluate(() => {
        document.body.insertAdjacentHTML('afterbegin', '<span class="v3">v3</span>');
        (window as never as XrayWindow).__xray.refresh();
      });
      await page.click('.v3');
      const read = () => page.evaluate(() => navigator.clipboard.readText());
      await page.getByRole('button', { name: 'Copy hsl(var(--surface))' }).click();
      await page.waitForFunction(() => document.querySelector('[data-xray=overlay]')!.shadowRoot!.querySelector('.live')!.textContent!.startsWith('Copied'));
      expect(await read()).toBe('hsl(var(--surface))');
      await page.locator('.more').click();
      await page.getByRole('button', { name: 'Copy hsl(var(--panel))' }).click();
      await vi.waitFor(async () => expect(await read()).toBe('hsl(var(--panel))'));
    });

    it('reaches every candidate, and each one copies', async () => {
      await open({ permissions: ['clipboard-read', 'clipboard-write'] });
      await page.click('.a');
      const padding = page.locator('.finding', { hasText: 'padding' });
      const expected = await page.evaluate(() => {
        const report = (window as never as XrayWindow).__xray.inspect(document.querySelector('.a')!) as {
          findings: { prop: string; tokens: string[] }[];
        };
        return report.findings.find((f) => f.prop === 'padding')!.tokens;
      });
      expect(expected.length).toBeGreaterThan(4);
      await padding.locator('.more').click();
      const listed = await padding.locator('.others li button span:first-child').allTextContents();
      expect([await padding.locator('.token .name').textContent(), ...listed]).toEqual(expected);
      await padding.locator('.others button').last().click();
      await padding.getByText('Copied').waitFor();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`var(${expected.at(-1)})`);
    });

    it('works without the async clipboard, as on a phone over the LAN', async () => {
      await open({}, { origin: INSECURE });
      expect(await page.evaluate(() => 'clipboard' in navigator)).toBe(false);
      await page.click('.b');
      await page.locator('.token .copy').first().click();
      await page.getByText('Copied', { exact: true }).waitFor();
      const name = await page.locator('.token .name').first().textContent();
      await page.keyboard.press('Escape');
      await page.focus('input');
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('ControlOrMeta+v');
      expect(await page.inputValue('input')).toBe(`var(${name})`);
    });
  });

  describe('pinning', () => {
    it('shows, moves, closes, and Esc backs out one step at a time', async () => {
      await open();
      await page.hover('.a');
      await page.locator('.panel').waitFor();
      const look = () =>
        page.evaluate(() => {
          const root = document.querySelector('[data-xray="overlay"]')!.shadowRoot!;
          return ['.panel', '.box'].map((s) => {
            const cs = getComputedStyle(root.querySelector(s)!);
            return `${cs.borderTopColor} ${cs.borderTopWidth}`;
          });
        });
      const hovering = await look();
      expect(await page.locator('.close').count()).toBe(0);

      await page.click('.a');
      const pinned = await look();
      expect(pinned[0]).not.toBe(hovering[0]);
      expect(pinned[1]).not.toBe(hovering[1]);
      expect(await state()).toBe('pinned');

      await page.click('.deep'); // clear of the panel
      expect(await tag()).toBe('div.deep');
      expect(await state()).toBe('pinned');

      await page.locator('.close').click();
      expect(await state()).toBe('inspecting');
      expect(await page.locator('.panel').isVisible()).toBe(false);
      expect(await active()).toBe(true);

      await page.click('.a');
      await page.keyboard.press('Escape');
      expect(await state()).toBe('inspecting');
      expect(await active()).toBe(true);
      await page.keyboard.press('Escape');
      expect(await active()).toBe(false);
    });

    it('keeps the whole press away from the page', async () => {
      await open();
      await page.click('.b');
      await page.locator('.close').click();
      expect(await heard()).toEqual([]);
      await page.evaluate(() => (window as never as XrayWindow).__xray.stop());
      await page.click('.b');
      expect(await heard()).toEqual(expect.arrayContaining(['pointerdown', 'mousedown', 'pointerup', 'click']));
    });

    it('lets go of an element the page removes', async () => {
      await open();
      await page.click('.b');
      await page.evaluate(() => document.querySelector('.b')!.remove());
      await page.locator('.panel').waitFor({ state: 'hidden' });
      expect(await state()).toBe('inspecting');
    });
  });

  describe('keyboard', () => {
    it('walks the tree with arrows, into shadow roots and out again', async () => {
      await open();
      await page.click('.a');
      const press = async (key: string) => {
        await page.keyboard.press(key);
        return tag();
      };
      expect(await press('ArrowLeft')).toBe('button.a');
      expect(await press('ArrowRight')).toBe('button.b');
      expect(await press('ArrowLeft')).toBe('button.a');
      expect(await press('ArrowUp')).toBe('div.row');
      expect(await press('ArrowDown')).toBe('button.a');
      for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
      expect(await tag()).toBe('x-card');
      expect(await press('ArrowDown')).toBe('p.in');
      expect(await press('ArrowUp')).toBe('x-card');
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp');
      expect(await tag()).toBe('body');
      // The script and our own host are the body's other children. Neither is a stop.
      await page.keyboard.press('ArrowDown');
      expect(await press('ArrowRight')).toBe('div.dark');
    });

    it('leaves arrows alone when unpinned, and in a field of the page', async () => {
      await open();
      await page.hover('.a');
      await page.locator('.panel').waitFor();
      await page.keyboard.press('ArrowUp');
      expect(await tag()).toBe('button.a');

      await page.click('.a');
      await page.focus('input');
      await page.evaluate(() => document.querySelector('input')!.setSelectionRange(2, 2));
      await page.keyboard.press('ArrowRight');
      expect(await tag()).toBe('button.a');
      expect(await page.evaluate(() => document.querySelector('input')!.selectionStart)).toBe(3);
    });

    it('takes focus only when asked, by Tab, and gives it back', async () => {
      await open();
      await page.focus('.b');
      await page.hover('.a');
      await page.click('.a');
      expect(await focusKey()).toBe(null);
      expect(await page.evaluate(() => document.activeElement!.className)).toBe('b');

      await page.keyboard.press('Tab');
      expect(await focusKey()).toBe('step:parent');
      const ring = await page.locator('.moves button').first().evaluate((el) => getComputedStyle(el).outlineStyle);
      expect(ring).toBe('solid');
      // The arrows rebuild the panel. Focus has to survive that.
      await page.keyboard.press('ArrowRight');
      expect(await focusKey()).toBe('step:parent');
      // Past the arrows that lead somewhere: a button has no child here.
      while ((await focusKey())?.startsWith('step:')) await page.keyboard.press('Tab');
      expect(await focusKey()).toBe('close');
      await page.keyboard.press('Enter');
      expect(await page.locator('.panel').isVisible()).toBe(false);
      expect(await page.evaluate(() => document.activeElement!.className)).toBe('b');
    });

    it('gives every control a name and a real button', async () => {
      await open();
      await page.click('.a');
      await page.locator('.more').first().click();
      const audit = await page.evaluate(() => {
        const root = document.querySelector('[data-xray="overlay"]')!.shadowRoot!;
        const buttons = [...root.querySelectorAll('button')];
        return {
          count: buttons.length,
          unnamed: buttons.filter((b) => !(b.getAttribute('aria-label') ?? b.textContent!).trim()).length,
          others: root.querySelectorAll('a, [onclick], [tabindex], summary, [role="button"]').length,
        };
      });
      expect(audit.count).toBeGreaterThan(8);
      expect(audit.unnamed).toBe(0);
      expect(audit.others).toBe(0);
    });
  });

  describe('touch', () => {
    const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

    it('pins what is tapped, in a sheet that stays off it', async () => {
      await open(PHONE);
      for (const selector of ['.a', '.deep']) {
        await page.tap(selector);
        expect(await state()).toBe('pinned');
        const [sheet, target, toolbar] = [await box('.panel'), await box(selector), await box('.toolbar')];
        expect(overlaps(sheet, target), selector).toBe(false);
        expect(overlaps(sheet, toolbar), selector).toBe(false);
        if (selector === '.a') expect(toolbar.y - (sheet.y + sheet.height)).toBeCloseTo(8, 0);
        await page.tap('.close');
      }
      expect(await heard()).toEqual([]);
    });

    // A phone, and a phone with the browser's own bars taking their share.
    it.each([844, 664])('shows the whole first finding without scrolling, %ipx tall', async (height) => {
      await open({ ...PHONE, viewport: { width: 390, height } });
      await page.tap('.a');
      expect(await page.locator('.axis').count()).toBe(2);
      const sheet = await box('.panel');
      const first = page.locator('.finding').first();
      expect(await first.getAttribute('data-severity')).toBe('high');
      expect(await page.locator('.panel .body').evaluate((el) => el.scrollTop)).toBe(0);
      const { y, height: tall } = (await first.boundingBox())!;
      expect(y + tall).toBeLessThanOrEqual(sheet.y + sheet.height);
      const copy = (await first.locator('.token .copy').boundingBox())!;
      expect(copy.y + copy.height).toBeLessThanOrEqual(sheet.y + sheet.height);

      const sizes = await page.locator('.panel button').evaluateAll((els) =>
        els.map((el) => el.getBoundingClientRect()).map((r) => Math.min(r.width, r.height)),
      );
      expect(Math.min(...sizes)).toBeGreaterThanOrEqual(24);
    });

    it('offers no keyboard shortcut to a finger, until a key is pressed', async () => {
      await open(PHONE);
      const toolbar = page.locator('.toolbar');
      expect(await toolbar.innerText()).not.toMatch(/Ctrl|Esc|Arrow/);
      expect(await toolbar.innerText()).toContain('Tap an element');
      await page.tap('.a');
      expect(await toolbar.innerText()).not.toMatch(/Ctrl|Esc|Arrow/);
      await page.keyboard.press('ArrowRight');
      expect(await toolbar.innerText()).toContain('Ctrl+Shift+X');
    });

    it('stays a sheet on a page that overflows sideways', async () => {
      await open(PHONE);
      await page.evaluate(() => (document.body.style.minWidth = '700px'));
      await page.tap('.a');
      // Nothing in its viewport tag keeps this page from being shown small, to fit it all in.
      const scale = await page.evaluate(() => visualViewport!.scale);
      expect(scale).toBeLessThan(1);
      for (const part of ['.panel', '.toolbar']) {
        const { x, width } = await box(part);
        expect(x * scale, part).toBeCloseTo(12, 0);
        expect(width * scale, part).toBeCloseTo(366, 0);
      }
    });

    it('scrolls inside the sheet, not the page', async () => {
      await open(PHONE);
      await page.tap('.a');
      const body = page.locator('.panel .body');
      expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      await body.evaluate((el) => el.scrollTo(0, 100));
      expect(await body.evaluate((el) => el.scrollTop)).toBe(100);
      expect(await page.evaluate(() => scrollY)).toBe(0);
    });
  });

  describe('what is said aloud', () => {
    /** Everything both live regions are given from here on, in order, the scan's marked as such. */
    const listen = () =>
      page.evaluate(() => {
        const root = document.querySelector('[data-xray="overlay"]')!.shadowRoot!;
        const said: string[] = ((window as never as { said: string[] }).said = []);
        for (const [selector, mark] of [['.live', ''], ['.spoken', 'scan: ']] as const) {
          const region = root.querySelector(selector)!;
          new MutationObserver(() => said.push(mark + region.textContent)).observe(region, { childList: true, characterData: true, subtree: true });
        }
      });
    const said = () => page.evaluate(() => (window as never as { said: string[] }).said);
    const spoken = async () => (await said()).filter((s) => !s.startsWith('scan: '));
    const live = () => page.locator('.live').textContent();
    const refresh = () => page.evaluate(() => (window as never as XrayWindow).__xray.refresh());
    const scanned = () => page.locator('.toolbar[data-scan="done"]').waitFor();
    const PINNED = expect.stringMatching(/^Pinned button\.a\. /);
    const flip = () => page.locator('.panel .chip[aria-pressed="false"]').first().click();

    it('is a pin once, however often the same pin is drawn again', async () => {
      await open();
      await scanned();
      await listen();
      await press('.a');
      expect(await spoken()).toEqual([PINNED]);

      await refresh();
      await scanned();
      await flip();
      await scanned();
      await page.evaluate(() => document.body.append(document.createElement('p')));
      await page.locator('.toolbar .rescan').click();
      await scanned();
      // One the page brings about, which starts in its own time and can be over in a few frames.
      await page.evaluate(() => {
        const w = window as never as { scans: string[] };
        w.scans = [];
        const toolbar = document.querySelector('[data-xray="overlay"]')!.shadowRoot!.querySelector<HTMLElement>('.toolbar')!;
        new MutationObserver(() => w.scans.push(toolbar.dataset.scan!)).observe(toolbar, { attributeFilter: ['data-scan'] });
        document.head.append(document.createElement('style'));
      });
      await expect.poll(() => page.evaluate(() => (window as never as { scans: string[] }).scans.at(-1))).toBe('done');
      expect(await tag()).toBe('button.a');
      expect(await spoken()).toEqual([PINNED]);
    });

    it('is each new pin, and letting go', async () => {
      await open();
      await scanned();
      await listen();
      await press('.a');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Escape');
      const B = expect.stringMatching(/^Pinned button\.b\. /);
      expect(await spoken()).toEqual([PINNED, B, 'Unpinned']);
      await press('.a');
      expect(await spoken()).toEqual([PINNED, B, 'Unpinned', PINNED]);
    });

    it('is still "Copied" after what was copied from is drawn again', async () => {
      await open({ permissions: ['clipboard-read', 'clipboard-write'] });
      await scanned();
      await press('.a');
      await listen();
      await page.locator('.panel .token .copy').first().click();
      await expect.poll(live).toMatch(/^Copied var\(--/);
      await flip();
      await scanned();
      await refresh();
      await scanned();
      expect(await live()).toMatch(/^Copied var\(--/);
      expect((await spoken()).filter((s) => s.startsWith('Pinned'))).toEqual([]);
    });

    it('is the totals of a scan when they are not the ones already given', async () => {
      await open();
      await scanned();
      await listen();
      await refresh();
      await scanned();
      expect(await said()).toEqual([]);
      await page.evaluate(() => document.querySelector('.b')!.remove());
      await refresh();
      await scanned();
      expect(await said()).toEqual([expect.stringMatching(/^scan: /)]);
    });
  });

  it('keeps the panel’s controls while there is nothing new to show, so that a press on one is not lost', async () => {
    await open({ permissions: ['clipboard-read', 'clipboard-write'] });
    await page.locator('.toolbar[data-scan="done"]').waitFor();
    await press('.a');
    const { x, y, width, height } = await box('.panel .token .copy >> nth=0');
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.evaluate(() => (window as never as XrayWindow).__xray.refresh());
    await page.mouse.up();
    await expect.poll(() => page.locator('.live').textContent()).toMatch(/^Copied var\(--/);
    // The control says so too, for as long as it would have.
    await page.evaluate(() => (window as never as XrayWindow).__xray.refresh());
    expect(await page.locator('.panel .token .copy').first().innerText()).toBe('Copied');

    // The element may still have moved.
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('.row')!.style.marginTop = '300px';
      (window as never as XrayWindow).__xray.refresh();
    });
    const element = await box('.a');
    await expect.poll(async () => Math.abs((await box('.box')).y - element.y)).toBeLessThan(1);
    expect(overlaps(await box('.panel'), element)).toBe(false);
  });

  describe('what a dev server puts on the page', () => {
    /** As Next has it: a host with its controls in a shadow root, here between .a and .b. */
    const portal = async (options: BrowserContextOptions = {}) => {
      await open(options);
      await page.evaluate(() => {
        const host = document.createElement('nextjs-portal');
        host.style.cssText = 'display:block;width:80px;height:60px';
        host.attachShadow({ mode: 'open' }).innerHTML = '<button class="next" style="width:80px;height:30px">Next</button>';
        host.shadowRoot!.querySelector('button')!.addEventListener('click', () => {
          document.documentElement.dataset.pressed = String(Number(document.documentElement.dataset.pressed ?? 0) + 1);
        });
        document.querySelector('.a')!.after(host);
      });
    };
    const pressed = () => page.evaluate(() => Number(document.documentElement.dataset.pressed ?? 0));
    const nothing = async () => {
      // Hovering renders on the next frame.
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      expect(await state()).toBe('inspecting');
      expect(await page.locator('.panel').isVisible()).toBe(false);
      expect(await page.locator('.box').isVisible()).toBe(false);
      expect(await analysed()).toBe(0);
    };

    it('is not picked up by the pointer, and still works', async () => {
      await portal();
      await page.hover('.next');
      await nothing();
      await page.hover('nextjs-portal', { position: { x: 40, y: 50 } });
      await nothing();
      await page.click('nextjs-portal', { position: { x: 40, y: 50 } });
      await nothing();
      expect(await pressed()).toBe(0);
      await page.click('.next');
      await nothing();
      expect(await pressed()).toBe(1);
      expect(await heard()).toEqual(expect.arrayContaining(['pointerdown', 'mousedown', 'pointerup', 'click']));
    });

    it('is not picked up by a finger, and still works', async () => {
      await portal({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      await page.tap('.next');
      await nothing();
      expect(await pressed()).toBe(1);
      await page.tap('nextjs-portal', { position: { x: 40, y: 50 } });
      await nothing();
    });

    it('leaves a pin where it was', async () => {
      await portal();
      await page.click('.deep');
      // The panel for .a would be over the button, and a click would wait for it to go away.
      expect(overlaps(await box('.panel'), await box('.next'))).toBe(false);
      await page.click('.next');
      expect(await pressed()).toBe(1);
      expect(await tag()).toBe('div.deep');
      expect(await state()).toBe('pinned');
    });

    it('is stepped over by the arrow keys', async () => {
      await portal();
      await page.click('.a');
      await page.keyboard.press('ArrowRight');
      expect(await tag()).toBe('button.b');
      await page.keyboard.press('ArrowLeft');
      expect(await tag()).toBe('button.a');
      // Nor is it anyone's first child.
      await page.evaluate(() => document.querySelector('.row')!.prepend(document.querySelector('nextjs-portal')!));
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowDown');
      expect(await tag()).toBe('button.a');
    });

    it('does not keep Tab from the panel by holding focus', async () => {
      await portal();
      await page.click('.next');
      await page.click('.a');
      await page.keyboard.press('Tab');
      expect(await focusKey()).toBe('step:parent');
    });
  });

  it('does not animate anything under reduced motion', async () => {
    const moving = () =>
      page.evaluate(() => {
        const root = document.querySelector('[data-xray="overlay"]')!.shadowRoot!;
        return [...root.querySelectorAll('*')].filter((el) => {
          const cs = getComputedStyle(el);
          return cs.transitionDuration.split(',').some((d) => parseFloat(d) > 0) || cs.animationName !== 'none';
        }).length;
      });
    const visit = async () => {
      await page.hover('.a');
      await page.locator('.panel').waitFor();
      await page.click('.a');
    };
    await open();
    await visit();
    expect(await moving()).toBeGreaterThan(0); // otherwise the next line proves nothing
    await page.context().close();
    await open({ reducedMotion: 'reduce' });
    await visit();
    expect(await moving()).toBe(0);
  });

  describe('source link', () => {
    const press = async (head: string) => {
      await open({ permissions: ['clipboard-read', 'clipboard-write'] }, { head });
      const requests: string[] = [];
      page.on('request', (r) => requests.push(r.url().replace(SECURE, '/')));
      await page.evaluate(() => document.querySelector('.a')!.setAttribute('data-xray-src', 'src/App.tsx:12:7'));
      await page.click('.a');
      await page.locator('.src').click();
      await page.locator('.src[data-done]').waitFor();
      return { requests, said: await page.locator('.src').textContent() };
    };

    it('asks Vite, under its configured base', async () => {
      const { requests, said } = await press('<script type="module" src="/app/@vite/client"></script>');
      expect(requests).toEqual(['/app/__open-in-editor?file=src%2FApp.tsx%3A12%3A7']);
      expect(said).toBe('Sent to your editor');
    });

    it('asks Next, in the parameters it reads', async () => {
      const { requests } = await press(
        '<script src="/docs/_next/static/main.js"></script><script>window.next = { version: "16" }</script>',
      );
      expect(requests).toEqual(['/docs/__nextjs_launch-editor?file=src%2FApp.tsx&line1=12&column1=7']);
    });

    it('copies the path, and requests nothing, when it knows neither', async () => {
      const { requests, said } = await press('');
      expect(requests).toEqual([]);
      expect(said).toContain('Path copied');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('src/App.tsx:12:7');
    });
  });

  describe('report cache', () => {
    const hover = async (selector: string) => {
      await page.hover(selector);
      const cls = selector.slice(1);
      await page.waitForFunction(
        (c) => document.querySelector('[data-xray="overlay"]')!.shadowRoot!.querySelector('.tag')?.textContent?.endsWith(c),
        cls,
      );
    };

    it('analyses an element once, however often it is visited', async () => {
      await open();
      await hover('.deep');
      await hover('.a');
      await hover('.deep');
      await hover('.a');
      expect(await analysed()).toBe(2);
    });

    it('starts again after a refresh, a flip, or the page changing its own theme', async () => {
      await open();
      await hover('.a');
      await page.evaluate(() => (window as never as XrayWindow).__xray.refresh());
      expect(await analysed()).toBe(2);

      await page.click('.a');
      const times = (cls: string) =>
        page.evaluate((c) => (window as never as XrayWindow).analysed.filter((a) => a === c).length, cls);
      const before = await times('a');
      await page.getByRole('button', { name: 'high', exact: true }).click();
      expect(await times('a')).toBe(before + 1);
      await page.keyboard.press('ArrowRight');
      await page.evaluate(() => document.body.setAttribute('data-density', 'medium'));
      await page.keyboard.press('ArrowLeft');
      expect(await times('a')).toBe(before + 2);
      // Once when it was stepped to, and again if the scan got to it before the step back.
      expect([1, 2]).toContain(await times('b'));
      expect(await page.locator('.chip[aria-pressed="true"]', { hasText: 'medium' }).count()).toBe(1);
    });
  });
});
