/**
 * The page scan and the list it fills: totals, grouping, choosing, staying true, and
 * leaving nothing behind. Driven through a real browser against `dist/client.js`.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContextOptions, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RecordAsyncOptions } from '../src/client/record';
import type { Recording } from '../src/shared/recording';
import { findChromium } from './browser';

const CLIENT = fileURLToPath(new URL('../dist/client.js', import.meta.url));
const chromium = await findChromium();
const ORIGIN = 'http://xray.test/';

const row = (i: number) => `<li class="item" data-xray-src="src/ui/List.tsx:9:7">${i}</li>`;
const FIXTURE = `<!doctype html>
<html><head><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/theme/site.css"></head>
<body data-density="medium"><main>
  <div class="wide" data-xray-src="src/App.tsx:4:3">as wide as the window</div>
  <button class="a" data-xray-src="src/ui/Button.tsx:12:5">one</button>
  <button class="b" data-xray-src="src/ui/Button.tsx:30:5">two</button>
  <span class="typo" data-xray-src="src/App.tsx:20:3">typo</span>
  <p class="plain">no stamp</p>
  <input value="text">
  <ul data-xray-src="src/ui/List.tsx:8:5">${Array.from({ length: 50 }, (_, i) => row(i)).join('')}</ul>
  <button class="far" data-xray-src="src/App.tsx:40:3">far right, far down</button>
  <x-card data-xray-src="src/App.tsx:50:3"></x-card>
</main>
<script>
  const root = document.querySelector('x-card').attachShadow({ mode: 'open' });
  root.innerHTML = '<style>.in { padding: 8px }</style><p class="in">shadow</p>';
</script></body></html>`;
const SHEET = `
  :root { --bg: rgb(255, 255, 255); --fg: rgb(10, 10, 10); --line: rgb(200, 200, 200); --gap: 7px; }
  .dark { --bg: rgb(20, 20, 20); --fg: rgb(250, 250, 250); --line: rgb(60, 60, 60); }
  [data-density='high'] { --space-100: 4px; --space-200: 8px; --space-300: 12px; --size-100: 20px; }
  [data-density='medium'] { --space-100: 8px; --space-200: 16px; --space-300: 24px; --size-100: 28px; }
  body { margin: 0; font: 16px/1.5 sans-serif; }
  ul { list-style: none; margin: 0; padding: 0; }
  button { border: 0; }
  .wide { margin-bottom: 40px; padding: 16px; }
  .a { padding: 8px; height: 28px; background-color: rgb(255, 255, 255); }
  .b { padding: 9px; }
  .typo { color: var(--nope); }
  .plain { margin: 0; padding: 8px; }
  .item { padding: 8px; }
  .far { position: absolute; top: 2600px; right: 30px; width: 90px; padding: 24px 0; }
`;

/** One of each verdict, and a missing token of each severity. */
const VERDICTS = `<!doctype html><style>
  :root { --fg: rgb(10, 10, 10); }
  [data-density='high'] { --space-100: 4px; --space-200: 8px; --space-300: 12px; }
  [data-density='medium'] { --space-100: 8px; --space-200: 16px; --space-300: 24px; }
  body, p { margin: 0; }
  .locked { padding: 8px; }
  .missing { color: var(--nope); }
  .fallback { color: var(--nope, rgb(1, 2, 3)); }
  .off { padding: 9px; }
  .drift { color: rgb(10, 10, 10); }
  .loose { color: rgb(0, 90, 200); }
</style>
<body data-density="medium"><p class="locked">a</p><p class="missing">b</p><p class="fallback">c</p><p class="off">d</p><p class="drift">e</p><p class="loose">f</p>`;

interface XrayApi {
  start(): void;
  stop(): void;
  refresh(): void;
  active: boolean;
  record(): Recording;
  recordAsync(options?: RecordAsyncOptions): Promise<Recording>;
}
interface Tracked {
  __xray: XrayApi;
  __xrayClient: { start(c: unknown): void };
  /** Listeners on the window and document, and timers, that are live right now. */
  live(): { listeners: number; timers: number };
  /** Everything the toolbar has said about the scan, in order. */
  states: string[];
}

/** `n` findings, each with an entry of its own, two to a file. */
const many = (n: number) =>
  `<!doctype html><meta name="viewport" content="width=device-width"><style>
  :root { --gap: 8px; } body { margin: 0; } p { margin: 0; height: 20px; padding: 9px; color: rgb(11, 11, 11); }
</style>${Array.from({ length: n }, (_, i) => `<p data-xray-src="src/features/${i % 3 ? 'a' : 'a-longer-folder/with/more/levels'}/File${i >> 1}.tsx:${i + 1}:3">${i}</p>`).join('')}`;

// Each test here takes a second or so, and several times that on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

describe.skipIf(!chromium)('the page findings list, in a real browser', () => {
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

  const open = async (options: BrowserContextOptions = {}, { start = true, html = FIXTURE, clock = false } = {}) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
    page = await context.newPage();
    if (clock) await page.clock.install();
    await page.addInitScript(() => {
      const listeners = new Set<string>();
      const timers = new Set<number>();
      const ids = new WeakMap<object, number>();
      let next = 0;
      const id = (o: object) => ids.get(o) ?? (ids.set(o, ++next), next);
      const key = (t: object, type: string, fn: object, o: unknown) =>
        [id(t), type, id(fn), typeof o === 'object' && o ? !!(o as { capture?: boolean }).capture : !!o].join();
      const { addEventListener: add, removeEventListener: remove } = EventTarget.prototype;
      const watched = (t: unknown) => t === document || t === window || t instanceof MediaQueryList;
      EventTarget.prototype.addEventListener = function (type: string, fn: never, o: never) {
        if (fn && watched(this)) listeners.add(key(this, type, fn, o));
        return add.call(this, type, fn, o);
      };
      EventTarget.prototype.removeEventListener = function (type: string, fn: never, o: never) {
        if (fn && watched(this)) listeners.delete(key(this, type, fn, o));
        return remove.call(this, type, fn, o);
      };
      const [set, clear] = [window.setTimeout, window.clearTimeout];
      window.setTimeout = ((fn: () => void, ms: number) => {
        const t = set(() => {
          timers.delete(t);
          fn();
        }, ms);
        timers.add(t);
        return t;
      }) as never;
      window.clearTimeout = ((t: number) => {
        timers.delete(t);
        clear(t);
      }) as never;
      (window as never as Tracked).live = () => ({ listeners: listeners.size, timers: timers.size });
    });
    await page.route(`${ORIGIN}**`, (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      return pathname.endsWith('.css') ? route.fulfill({ contentType: 'text/css', body: SHEET }) : route.fulfill({ status: 404, body: '' });
    });
    await page.goto(ORIGIN);
    await page.addScriptTag({ content: readFileSync(CLIENT, 'utf8') });
    await page.evaluate(() => (window as never as Tracked).__xrayClient.start({ hotkeys: [] }));
    if (!start) return;
    await begin();
    await scanned();
  };

  /** Start xray, keeping a note of every state the scan goes through. */
  const begin = () =>
    page.evaluate(() => {
      const w = window as never as Tracked;
      w.__xray.start();
      const root = document.querySelector('[data-xray="overlay"]')!.shadowRoot!;
      const bar = root.querySelector<HTMLElement>('.toolbar')!;
      w.states = [bar.dataset.scan!];
      new MutationObserver(() => {
        if (w.states.at(-1) !== bar.dataset.scan) w.states.push(bar.dataset.scan!);
      }).observe(bar, { attributes: true, attributeFilter: ['data-scan'] });
    });
  /** Never let the page be still, so that the totals stay out of date. */
  const keepChanging = () =>
    page.evaluate(() => {
      const extra = Object.assign(document.createElement('div'), { hidden: true });
      setInterval(() => (extra.isConnected ? extra.remove() : document.body.append(extra)), 50);
    });
  const scanned = () => page.locator('.toolbar[data-scan="done"]').waitFor();
  /** How many scans have finished. */
  const scans = () => page.evaluate(() => (window as never as Tracked).states.filter((s) => s === 'done').length);
  /** What `selector` says of each verdict, in the order it says it. */
  const counts = (selector: string) =>
    page.locator(selector).evaluate((el) =>
      Object.fromEntries(
        [...el.querySelectorAll<HTMLElement>('[data-verdict]')].map((c) => [c.dataset.verdict!, parseInt(c.textContent!, 10)]),
      ),
    );
  const totals = () => counts('.totals');
  /** The same, counted here from the findings of a recording. */
  const recorded = () =>
    page.evaluate(() => {
      const kinds: Record<string, number> = {};
      for (const { kind } of (window as never as Tracked).__xray.record().findings) {
        if (kind !== 'tokenized') kinds[kind] = (kinds[kind] ?? 0) + 1;
      }
      return kinds;
    });
  const tag = () => page.locator('.panel .tag').textContent();
  const state = () => page.locator('.toolbar').getAttribute('data-state');
  const active = () => page.evaluate(() => (window as never as Tracked).__xray.active);
  const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
  const overlaps = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
    a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
  const place = (path: string) => page.locator('.place').filter({ has: page.locator('h3', { hasText: new RegExp(`${path.replaceAll('.', '\\.')}$`) }) });
  const openList = async () => {
    await page.locator('.totals').click();
    await page.locator('.entry').first().waitFor();
  };

  describe('totals', () => {
    it('shows progress, then what a recording says', async () => {
      await open({}, { start: false });
      const said = await page.evaluate(async () => {
        (window as never as Tracked).__xray.start();
        const root = document.querySelector('[data-xray="overlay"]')!.shadowRoot!;
        const said = new Set<string>();
        while (root.querySelector<HTMLElement>('.toolbar')!.dataset.scan !== 'done') {
          said.add(root.querySelector('.totals')!.textContent!);
          await new Promise((r) => {
            const { port1, port2 } = new MessageChannel();
            port1.onmessage = r;
            port2.postMessage(0);
          });
        }
        return [...said];
      });
      expect(said[0]).toBe('Scanning');
      expect(said.some((s) => /^Scanning \d+%$/.test(s))).toBe(true);
      expect(await totals()).toEqual(await recorded());
      expect((await totals())['variant-locked']).toBeGreaterThan(2);
      expect(await page.locator('.totals').getAttribute('aria-label')).toMatch(/^Page findings: \d+ locked, /);
      expect(await page.locator('.toolbar [role="status"]').textContent()).toMatch(/\d+ locked/);
    });

    it('names and counts all five verdicts, and says the same aloud', async () => {
      await open({}, { html: VERDICTS });
      const kinds = await recorded();
      expect(Object.keys(kinds).sort()).toEqual(['literal', 'off-scale', 'unresolved', 'untokenized', 'variant-locked']);
      expect(await totals()).toEqual(kinds);
      const said = [
        `${kinds['variant-locked']} locked`, `${kinds.unresolved} missing`, `${kinds['off-scale']} off-scale`,
        `${kinds.literal} drift`, `${kinds.untokenized} untokenised`,
      ];
      expect(await page.locator('.totals [data-verdict]').allTextContents()).toEqual(said);
      expect(await page.locator('.totals').getAttribute('aria-label')).toBe(`Page findings: ${said.join(', ')}`);
      // Mentioned, never flagged.
      expect(await page.locator('.totals .badge').count()).toBe(4);
    });

    it('counts a missing token as missing when a fallback renders', async () => {
      await open({}, { html: '<!doctype html><style>:root{--c:red} p{color:var(--nope, rgb(1, 2, 3))}</style><p>fallback</p>' });
      const found = await page.evaluate(() =>
        (window as never as Tracked).__xray.record().findings.map((f) => [f.kind, f.severity]),
      );
      expect(found).toEqual([['unresolved', 'medium']]);
      expect(await page.locator('.totals [data-verdict]').allTextContents()).toEqual(['1 missing']);
      await openList();
      expect(await page.locator('.sums [data-verdict]').allTextContents()).toEqual(['1 missing']);
      await page.locator('.entry').click();
      expect(await page.locator('.counts').innerText()).toBe('1 missing');
      expect(await page.locator('.list').innerText()).not.toMatch(/locked|off-scale/);
    });

    it('stays calm about a page where nothing is wrong but something is untokenised', async () => {
      await open({}, { html: '<!doctype html><style>:root{--c:red} p{margin:0;color:rgb(0, 90, 200)}</style><p>one of a kind</p>' });
      expect(await recorded()).toEqual({ untokenized: 1 });
      expect(await page.locator('.totals').innerText()).toMatch(/^No problems found\s+1 untokenised$/);
      expect(await page.locator('.totals').getAttribute('aria-label')).toBe('Page findings: no problems found, 1 untokenised');
      await openList();
      expect(await page.locator('.list').innerText()).toContain('No problems found');
      expect(await page.locator('.summary').textContent()).toBe('');
      await page.locator('.entry').click();
      expect(await page.locator('.counts').innerText()).toMatch(/^Nothing to fix\s+1 untokenised$/);
      expect(await page.locator('.badge').count()).toBe(0);
    });

    it('keeps five verdicts in the thousands on screen, clear of everything, at any width', async () => {
      await open({}, { html: VERDICTS });
      for (const width of [320, 390, 500, 639, 640, 700, 819, 820, 960, 1119, 1120, 1440]) {
        await page.setViewportSize({ width, height: 700 });
        // Past the scan a resize asks for, so that it does not put the real numbers back.
        await page.waitForTimeout(450);
        await scanned();
        await page.evaluate(() => {
          const root = document.querySelector('[data-xray="overlay"]')!.shadowRoot!;
          root.querySelector<HTMLElement>('.rescan')!.hidden = false;
          for (const el of root.querySelectorAll('.totals [data-verdict]')) el.textContent = el.textContent!.replace(/\d+/, '1234');
        });
        const bar = await box('.toolbar');
        expect(bar.x, `${width}`).toBeGreaterThanOrEqual(0);
        expect(bar.x + bar.width, `${width}`).toBeLessThanOrEqual(width);
        const parts: Parameters<typeof overlaps>[0][] = [];
        for (const el of await page.locator('.toolbar button, .toolbar [data-verdict], .toolbar .name, .toolbar .state, .toolbar kbd').all()) {
          const b = await el.boundingBox();
          if (!b?.width) continue;
          expect(b.x + b.width, `${width}`).toBeLessThanOrEqual(bar.x + bar.width);
          expect(b.y + b.height, `${width}`).toBeLessThanOrEqual(bar.y + bar.height);
          if ((await el.getAttribute('data-verdict')) === null) parts.push(b);
        }
        parts.forEach((a, i) => parts.slice(i + 1).forEach((b) => expect(overlaps(a, b), `${width}`).toBe(false)));

        // The chevron belongs to the last count, and never drops to a line of its own.
        for (const numbers of [[1234, 1234, 1234, 1234, 1234], [6, 0, 1, 5, 1], [12, 3, 40, 128, 7]]) {
          for (const rescan of [true, false]) {
            const { last, chevron } = await page.evaluate(
              ({ numbers, rescan }) => {
                const root = document.querySelector('[data-xray="overlay"]')!.shadowRoot!;
                root.querySelector<HTMLElement>('.rescan')!.hidden = !rescan;
                const chips = [...root.querySelectorAll<HTMLElement>('.totals [data-verdict]')];
                chips.forEach((el, i) => {
                  el.hidden = !numbers[i];
                  el.textContent = el.textContent!.replace(/\d+/, String(numbers[i]));
                });
                const rect = (el: Element) => el.getBoundingClientRect().toJSON() as DOMRect;
                return { last: rect(chips.at(-1)!), chevron: rect(root.querySelector('.totals .chevron')!) };
              },
              { numbers, rescan },
            );
            const at = `${width}, ${numbers}, ${rescan ? 'with' : 'without'} Rescan`;
            expect(chevron.width, at).toBeGreaterThan(0);
            const middle = (chevron.top + chevron.bottom) / 2;
            expect(middle, at).toBeGreaterThan(last.top);
            expect(middle, at).toBeLessThan(last.bottom);
            expect(chevron.left - last.right, at).toBeGreaterThanOrEqual(0);
            expect(chevron.left - last.right, at).toBeLessThanOrEqual(12);
          }
        }
      }
    }, 60_000);

    it('says so plainly when there is nothing to fix', async () => {
      await open({}, { html: '<!doctype html><style>:root{--c:red} p{color:var(--c)}</style><p>fine</p>' });
      expect(await page.locator('.totals').innerText()).toBe('No problems found');
      await page.locator('.totals').click();
      expect(await page.locator('.list').innerText()).toContain('No problems found');
      expect(await page.locator('.list .shut').evaluate((el) => (el.getRootNode() as ShadowRoot).activeElement === el)).toBe(true);
    });

    it('fits a 320px screen with every control showing, clear of the list and the panel', async () => {
      await open({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true });
      await keepChanging();
      await page.locator('.rescan').waitFor();
      const bar = await box('.toolbar');
      expect(bar.x).toBeGreaterThanOrEqual(0);
      expect(bar.x + bar.width).toBeLessThanOrEqual(320);
      for (const el of await page.locator('.toolbar button').all()) {
        const b = (await el.boundingBox())!;
        expect(b.x + b.width).toBeLessThanOrEqual(bar.x + bar.width);
        expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(24);
      }
      await openList();
      expect(overlaps(await box('.list'), await box('.toolbar'))).toBe(false);
      await page.locator('.entry').first().tap();
      expect(overlaps(await box('.panel'), await box('.toolbar'))).toBe(false);
    });
  });

  describe('list', () => {
    it('neither lists nor counts what a dev server adds', async () => {
      const inside = '<style>p, .next { margin: 0; padding: 8px }</style><p class="plain">theirs</p><p class="next">theirs</p>';
      await open({}, { html: FIXTURE.replace('</main>', `</main><nextjs-portal><template shadowrootmode="open">${inside}</template><p class="plain">theirs</p></nextjs-portal>`) });
      await openList();
      expect(await page.locator('.list').innerText()).not.toMatch(/nextjs|\.next/);
      expect(await place('.plain').locator('.share').textContent()).toBe('site.css · 1 element');
    });

    it('groups by line, or by rule where there is no line, worst first', async () => {
      await open();
      await openList();
      const groups = await page.locator('.place').evaluateAll((els) =>
        els.map((el) => ({
          path: el.querySelector('h3')!.textContent!,
          weight: ['high', 'medium', 'low'].map((s) =>
            [...el.querySelectorAll(`.sums .${s}`)].reduce((n, b) => n + parseInt(b.textContent!, 10), 0),
          ),
        })),
      );
      const weights = groups.map((g) => g.weight);
      expect(weights).toEqual([...weights].sort((a, b) => b[0]! - a[0]! || b[1]! - a[1]! || b[2]! - a[2]!));
      expect(groups[0]!.path).toBe('src/ui/Button.tsx:12');
      expect(groups.map((g) => g.path)).toContain('.plain');
      expect(await place('.plain').locator('.share').textContent()).toBe('site.css · 1 element');
      expect(await place('App.tsx:20').locator('.badge').textContent()).toBe('1 missing');
      // Every finding is in one place, and in only one.
      const sums = await page.locator('.sums [data-verdict]').evaluateAll((els) =>
        els.reduce<Record<string, number>>((all, el) => {
          const kind = (el as HTMLElement).dataset.verdict!;
          return { ...all, [kind]: (all[kind] ?? 0) + parseInt(el.textContent!, 10) };
        }, {}),
      );
      expect(sums).toEqual(await totals());
    });

    it('counts the elements that share a line, not the few that were sampled', async () => {
      await open();
      await openList();
      const list = place('List.tsx:9');
      expect(await list.locator('.share').textContent()).toBe('50 elements');
      expect(await list.locator('.entry').count()).toBe(1);
    });

    it('scrolls to and pins what is chosen, with the list still there and off it', async () => {
      await open();
      await openList();
      await place('App.tsx:40').locator('.entry').click();
      expect(await tag()).toBe('button.far');
      expect(await state()).toBe('pinned');
      expect(await page.locator('.entry[aria-current="true"] .what').textContent()).toBe('button.far');
      const [target, list, panel, bar] = [await box('.far'), await box('.list'), await box('.panel'), await box('.toolbar')];
      expect(target.y).toBeGreaterThanOrEqual(0);
      expect(target.y + target.height).toBeLessThanOrEqual(900);
      for (const [name, a, b] of [
        ['list on element', list, target], ['panel on element', panel, target], ['panel on list', panel, list],
        ['list on toolbar', list, bar], ['toolbar on element', bar, target], ['panel on toolbar', panel, bar],
      ] as const) expect(overlaps(a, b), name).toBe(false);

      // It fills the width, so there is no side to go to.
      await place('App.tsx:4').locator('.entry').click();
      expect(await tag()).toBe('div.wide');
      expect(overlaps(await box('.list'), await box('.wide'))).toBe(false);
      expect(overlaps(await box('.panel'), await box('.wide'))).toBe(false);
      expect(overlaps(await box('.panel'), await box('.list'))).toBe(false);
    });

    it('reaches inside a shadow root', async () => {
      await open();
      await openList();
      expect(await place('App.tsx:50').locator('.what').textContent()).toBe('p.in in a child');
      await place('App.tsx:50').locator('.entry').click();
      expect(await tag()).toBe('p.in');
    });

    it('says when the element has gone', async () => {
      await open();
      await openList();
      await page.evaluate(() => document.querySelector('.b')!.remove());
      const entry = place('Button.tsx:30').locator('.entry');
      await entry.click();
      expect(await entry.innerText()).toContain('No longer on the page');
      expect(await state()).toBe('inspecting');
    });
  });

  describe('staying true', () => {
    it('scans again after a refresh, a flip in the panel, and the page switching theme', async () => {
      await open();
      await openList();
      const before = await totals();
      const problems = async () =>
        Object.entries(await totals()).reduce((n, [kind, count]) => (kind === 'untokenized' ? n : n + count), 0);
      const again = async (count: number) => {
        await page.waitForFunction((n) => (window as never as Tracked).states.filter((s) => s === 'done').length >= n, count);
        expect(await totals()).toEqual(await recorded());
        expect(await page.locator('.summary').textContent()).toBe(
          `${await problems()} problems in ${await page.locator('.place:has(.badge)').count()} places`,
        );
      };

      await page.evaluate(() => {
        document.querySelector('.b')!.remove();
        (window as never as Tracked).__xray.refresh();
      });
      await again(2);
      expect(await totals()).not.toEqual(before);
      expect(await place('Button.tsx:30').count()).toBe(0);

      const medium = await totals();
      await place('Button.tsx:12').locator('.entry').click();
      await page.getByRole('button', { name: 'high', exact: true }).click();
      await again(3);
      expect(await totals()).not.toEqual(medium);

      await page.evaluate(() => document.body.setAttribute('data-density', 'medium'));
      await again(4);
      expect(await totals()).toEqual(medium);
      // And the panel beside it agrees.
      expect(await page.locator('.chip[aria-pressed="true"]', { hasText: 'medium' }).count()).toBe(1);
      await page.waitForTimeout(400);
      expect(await scans()).toBe(4);
    });

    it('turns a burst of changes into one scan', async () => {
      await open();
      await page.evaluate(async () => {
        for (let i = 0; i < 12; i++) {
          document.body.setAttribute('data-density', i % 2 ? 'medium' : 'high');
          if (i % 3 === 0) (window as never as Tracked).__xray.refresh();
          await new Promise((r) => setTimeout(r, 15));
        }
      });
      await page.waitForTimeout(600);
      expect(await scans()).toBe(2);
      expect(await totals()).toEqual(await recorded());
    });

    it('scans again after a burst of new content, and not for an animation or a clock', async () => {
      await open();
      const before = await totals();
      // Nor for our own probing: none of them changes a finding.
      await page.evaluate(async () => {
        const el = document.querySelector<HTMLElement>('.b')!;
        for (let i = 0; i < 5; i++) {
          el.style.transform = `translateX(${i}px)`;
          el.textContent = String(i);
          await new Promise((r) => setTimeout(r, 10));
        }
      });
      await page.waitForTimeout(400);
      expect(await scans()).toBe(1);
      expect(await page.locator('.rescan').isVisible()).toBe(false);

      await page.evaluate(async () => {
        for (let i = 0; i < 20; i++) {
          document.body.append(Object.assign(document.createElement('div'), { className: 'b' }));
          await new Promise((r) => setTimeout(r, 10));
        }
      });
      await page.waitForFunction(() => (window as never as Tracked).states.filter((s) => s === 'done').length === 2);
      await page.waitForTimeout(400);
      expect(await scans()).toBe(2);
      expect(await page.locator('.rescan').isVisible()).toBe(false);
      expect(await totals()).not.toEqual(before);
      expect(await totals()).toEqual(await recorded());
    });

    /** How many scans have been started, whether or not they finished. */
    const started = () => page.evaluate(() => (window as never as Tracked).states.filter((s) => s === 'scanning').length);
    const outOfDate = async () => {
      expect(await page.locator('.toolbar').getAttribute('data-scan')).toBe('done');
      expect(await page.locator('.rescan').isVisible()).toBe(true);
      expect(await page.locator('.totals').getAttribute('aria-label')).toContain('may be out of date');
    };

    it('stops obliging a page that inserts a stylesheet every 2.2 seconds, until asked', async () => {
      await open({}, { clock: true });
      /** Thirty seconds of it, letting each scan finish. */
      const insert = async (seconds: number) => {
        for (let at = 0; at < seconds; at += 2.2) {
          await page.evaluate(() => document.head.append(document.createElement('style')));
          await page.clock.runFor(2200);
          await scanned();
        }
      };
      expect(await started()).toBe(1);
      await insert(30);
      // The one from starting, then five the page asked for.
      expect(await started()).toBe(6);
      await outOfDate();

      // A quiet spell does not start it off again.
      await page.clock.runFor(60_000);
      await insert(10);
      expect(await started()).toBe(6);
      await outOfDate();

      await page.locator('.rescan').click();
      await page.clock.runFor(200);
      await scanned();
      expect(await started()).toBe(7);
      expect(await page.locator('.rescan').isVisible()).toBe(false);
      // Asking for one means the next change is followed again, and as far as the last time.
      await insert(2);
      expect(await started()).toBe(8);
      expect(await page.locator('.rescan').isVisible()).toBe(false);
      await insert(28);
      expect(await started()).toBe(12);
      await outOfDate();
    }, 30_000);

    it('stops obliging a page that puts something new on it every 2.2 seconds, until asked', async () => {
      await open({}, { clock: true });
      const add = async (times: number) => {
        for (let i = 0; i < times; i++) {
          await page.evaluate(() => document.body.append(Object.assign(document.createElement('div'), { className: 'b' })));
          await page.clock.runFor(2200);
          await scanned();
        }
      };
      await add(5);
      expect(await started()).toBe(6);
      expect(await page.locator('.rescan').isVisible()).toBe(false);
      await add(8);
      expect(await started()).toBe(6);
      await outOfDate();
      await page.locator('.rescan').click();
      await page.clock.runFor(200);
      await scanned();
      expect(await started()).toBe(7);
      expect(await page.locator('.rescan').isVisible()).toBe(false);
    }, 30_000);

    /** Every reading of the toolbar for `ms`, without repeats. */
    const readings = (ms: number) =>
      page.evaluate(async (ms) => {
        const bar = document.querySelector('[data-xray="overlay"]')!.shadowRoot!.querySelector<HTMLElement>('.toolbar')!;
        const seen: string[] = [];
        const read = () => {
          const now = `${bar.dataset.scan}${bar.querySelector<HTMLElement>('.rescan')!.hidden ? '' : ' rescan'}`;
          if (seen.at(-1) !== now) seen.push(now);
        };
        read();
        const watch = new MutationObserver(read);
        watch.observe(bar, { subtree: true, childList: true, attributes: true });
        await new Promise((r) => setTimeout(r, ms));
        watch.disconnect();
        return seen;
      }, ms);

    it('settles after one more scan when the page answers xray starting', async () => {
      await open({}, { start: false });
      // As React does on a page with a button for xray: once the first scan is under way.
      await page.evaluate(() => {
        const up = new MutationObserver(() => {
          const bar = document.querySelector('[data-xray="overlay"]')?.shadowRoot?.querySelector('.totals');
          if (!bar) return;
          up.disconnect();
          const scanning = new MutationObserver(() => {
            if (!/%/.test(bar.textContent!)) return;
            scanning.disconnect();
            document.body.append(Object.assign(document.createElement('div'), { className: 'b', textContent: 'Stop inspecting' }));
          });
          scanning.observe(bar, { subtree: true, childList: true });
        });
        up.observe(document.documentElement, { childList: true, subtree: true });
      });
      await begin();
      expect(await readings(2500)).toEqual(['scanning', 'done', 'scanning', 'done']);
      expect(await started()).toBe(2);
      expect(await totals()).toEqual(await recorded());
    });

    it('takes no notice of a page that copies its theme into the document, while xray looks at others', async () => {
      const mirror = `<output class="now"><b>light</b></output><script>
        window.told = 0;
        const now = document.querySelector('.now');
        const say = () => {
          told++;
          const theme = document.body.className + ' ' + document.body.getAttribute('data-density');
          if (now.dataset.theme !== theme) { now.dataset.theme = theme; now.innerHTML = '<b>' + theme + '</b>'; }
        };
        say();
        new MutationObserver(say).observe(document.body, { attributes: true, attributeFilter: ['class', 'data-density'] });
      </script>`;
      await open({}, { start: false, html: FIXTURE.replace('</body>', `${mirror}</body>`) });
      await begin();
      expect(await readings(1500)).toEqual(['scanning', 'done']);
      // It did hear of them, or this would show nothing.
      expect(await page.evaluate(() => (window as never as { told: number }).told)).toBeGreaterThan(1);
      await page.evaluate(() => window.__xray!.pin(document.querySelector('.b')!));
      expect(await readings(600)).toEqual(['done']);

      // A real switch is answered by the page, and both are one change.
      await page.evaluate(() => document.body.classList.toggle('dark'));
      expect(await readings(2000)).toEqual(['done', 'scanning', 'done']);
      expect(await started()).toBe(2);
      expect(await page.locator('.now').textContent()).toContain('dark');
    });

    it('holds still while a page switches theme every 200ms, and scans when it stops', async () => {
      await open();
      const html = () => page.evaluate(() => document.querySelector('[data-xray="overlay"]')!.shadowRoot!.querySelector('.scan')!.innerHTML);
      await page.evaluate(() => {
        const w = window as never as { flicking: number };
        w.flicking = window.setInterval(() => document.body.classList.toggle('dark'), 200);
      });
      await page.waitForTimeout(1200);
      await outOfDate();
      const [states, before] = [await started(), await html()];
      for (let i = 0; i < 20; i++) {
        await page.waitForTimeout(70);
        expect(await html()).toBe(before);
      }
      expect(await started()).toBe(states);
      expect(states).toBeLessThanOrEqual(3);

      await page.evaluate(() => clearInterval((window as never as { flicking: number }).flicking));
      await page.waitForFunction((n) => (window as never as Tracked).states.filter((s) => s === 'scanning').length > n, states);
      await scanned();
      expect(await page.locator('.rescan').isVisible()).toBe(false);
      expect(await totals()).toEqual(await recorded());
    });

    it('says it has not scanned, and offers to, when the page was never still enough to start', async () => {
      const busy = `<script>setInterval(() => document.body.classList.toggle('dark'), 15)</script>`;
      await open({}, { start: false, html: FIXTURE.replace('</body>', `${busy}</body>`) });
      await begin();
      await page.locator('.toolbar[data-scan="idle"]').waitFor();
      const states = await started();
      await page.waitForTimeout(600);
      expect(await started()).toBe(states);
      expect(await page.locator('.totals').innerText()).toBe('Not scanned');
      expect(await page.locator('.rescan').isVisible()).toBe(true);
    });

    /** An element with two locked values, thrown away and made again every `ms`. */
    const remade = (ms: number, css = '.hard { background: #fff; color: #111; padding: 8px; }') => `<!doctype html><style>
      :root { --bg: #fff; --fg: #111; --line: #ddd; } html.dark { --bg: #111; --fg: #eee; --line: #333; }
      body { margin: 0; background: var(--bg); color: var(--fg); } ${css}
    </style><div id="root"></div><script>
      let n = 0;
      window.tick = () => { document.querySelector('#root').innerHTML = '<div class="hard">tick ' + ++n + '</div>'; };
      tick();
      setInterval(tick, ${ms});
    </script>`;

    it('never calls a page clean when what it went to look at was gone', async () => {
      await open({}, { start: false, html: remade(100) });
      await begin();
      const said = await page.evaluate(async () => {
        const totals = document.querySelector('[data-xray="overlay"]')!.shadowRoot!.querySelector<HTMLElement>('.totals')!;
        const seen: string[] = [];
        // Every reading a person could have made, and not only the ones on the beat.
        new MutationObserver(() => seen.push(totals.innerText)).observe(totals, { childList: true, subtree: true });
        for (let i = 0; i < 200; i++) {
          await new Promise((r) => setTimeout(r, 100));
          seen.push(totals.innerText);
          if (i % 5 === 0) (window as never as Tracked).__xray.refresh();
        }
        return seen;
      });
      expect(said.filter((text) => /No problems/.test(text))).toEqual([]);
      expect(said.some((text) => text.startsWith('2 locked'))).toBe(true);
    }, 40_000);

    it('looks again at a page that changed under it, and calls it clean only once it has seen it whole', async () => {
      const clean = remade(60_000, '.hard { color: var(--fg); } p { margin: 0; }');
      await open({}, { start: false, html: clean });
      // Something changes in the course of every scan, however quick, the first one included.
      await page.evaluate(() => {
        const w = window as never as { tick(): void; busy: boolean };
        w.busy = true;
        const added = new MutationObserver(() => {
          const totals = document.querySelector('[data-xray="overlay"]')?.shadowRoot?.querySelector('.totals');
          if (!totals) return;
          added.disconnect();
          new MutationObserver(() => w.busy && /%/.test(totals.textContent!) && w.tick()).observe(totals, { childList: true, subtree: true });
        });
        added.observe(document.documentElement, { childList: true, subtree: true });
      });
      await begin();
      // As often as any page may ask for, and then it says that it does not know.
      // The longest it waits between two of them is two seconds.
      for (let before = -1, now = 0; before !== now; before = now, now = await started()) await page.waitForTimeout(2500);
      expect(await page.locator('.toolbar').getAttribute('data-scan')).toBe('idle');
      expect(await page.locator('.totals').innerText()).toBe('Not scanned');
      expect(await page.locator('.rescan').isVisible()).toBe(true);
      expect(await scans()).toBe(0);

      await page.evaluate(() => ((window as never as { busy: boolean }).busy = false));
      await page.locator('.rescan').click();
      await scanned();
      expect(await page.locator('.totals').innerText()).toBe('No problems found');
      expect(await page.locator('.rescan').isVisible()).toBe(false);
    });

    it('says how far it got, where it did not get to the end of a page', async () => {
      const long = `<!doctype html><style>p { margin: 0; }</style>${Array.from({ length: 2100 }, (_, i) => `<p class="p${i}">${i}</p>`).join('')}`;
      await open({}, { html: long });
      expect(await page.locator('.totals').innerText()).toBe('No problems in the first 2000 elements');
      expect(await page.locator('.totals').getAttribute('aria-label')).toBe('Page findings: no problems in the first 2000 elements');
      await page.locator('.totals').click();
      expect(await page.locator('.list').innerText()).not.toContain('No problems found');
    });

    it('does not vouch for an element that it could not read', async () => {
      const html = `<!doctype html><p>fine</p><p class="odd">not</p><script>
        const real = window.getComputedStyle;
        window.getComputedStyle = (el, pseudo) => { if (el.className === 'odd') throw new Error('no'); return real(el, pseudo); };
      </script>`;
      await open({}, { html });
      expect(await page.locator('.totals').innerText()).toBe('No problems in what xray could read');
    });

    it('scans by itself after one change, however long after the last', async () => {
      await open({}, { clock: true });
      for (let i = 1; i <= 3; i++) {
        await page.evaluate(() => document.body.classList.toggle('dark'));
        await page.clock.runFor(60_000);
        await scanned();
        expect(await started()).toBe(1 + i);
        expect(await page.locator('.rescan').isVisible()).toBe(false);
      }
    });

    it('leaves nothing behind when stopped halfway', async () => {
      await open({}, { start: false });
      const { before, after, during, hosts, html } = await page.evaluate(async () => {
        const w = window as never as Tracked;
        const html = document.body.outerHTML;
        const before = w.live();
        w.__xray.start();
        const bar = document.querySelector('[data-xray="overlay"]')!.shadowRoot!.querySelector<HTMLElement>('.totals')!;
        await new Promise<void>((resolve) => {
          const seen = new MutationObserver(() => {
            if (!/%/.test(bar.textContent!)) return;
            seen.disconnect();
            resolve();
          });
          seen.observe(bar, { childList: true, subtree: true, characterData: true });
        });
        const during = w.live();
        w.__xray.stop();
        const after = w.live();
        await new Promise((r) => setTimeout(r, 300));
        return { before, during, after, hosts: document.querySelectorAll('[data-xray]').length, html: html === document.body.outerHTML };
      });
      expect(during.listeners).toBeGreaterThan(before.listeners);
      expect(after).toEqual(before);
      expect(hosts).toBe(0);
      expect(html).toBe(true);
    });
  });

  describe('recordAsync', () => {
    it('resolves to what record() returns, with the overlay on or off', async () => {
      await open({}, { start: false });
      for (const on of [false, true]) {
        const [async, sync] = await page.evaluate(async (on) => {
          const { __xray } = window as never as Tracked;
          if (on) __xray.start();
          const strip = ({ createdAt, scanned: { durationMs, ...scanned }, ...rest }: Recording) => ({ ...rest, scanned });
          return [strip(await __xray.recordAsync()), strip(__xray.record())];
        }, on);
        expect(async).toEqual(sync);
        expect(sync!.findings.length).toBeGreaterThan(5);
      }
    });

    it('rejects with AbortError when aborted, refreshed, flipped or stopped', async () => {
      await open();
      const outcomes = await page.evaluate(async () => {
        const { __xray } = window as never as Tracked;
        const run = (interrupt: (c: AbortController) => void) => {
          const controller = new AbortController();
          let calls = 0;
          return __xray
            .recordAsync({ sliceMs: 0, signal: controller.signal, onProgress: () => ++calls === 2 && interrupt(controller) })
            .then(() => 'finished', (e: DOMException) => e.name);
        };
        const aborted = new AbortController();
        aborted.abort('a reason');
        return [
          await __xray.recordAsync({ signal: aborted.signal }).then(() => 'finished', (e: DOMException) => e.name),
          await run((c) => c.abort()),
          await run(() => __xray.refresh()),
          await run(() => document.body.setAttribute('data-density', 'high')),
          await run(() => __xray.stop()),
          // A change made just before the call is part of what it reads.
          await (__xray.start(), document.body.setAttribute('data-density', 'medium'), run(() => {})),
        ];
      });
      expect(outcomes).toEqual([...Array(5).fill('AbortError'), 'finished']);
    });
  });

  describe('keyboard', () => {
    const focus = () =>
      page.evaluate(() => {
        const el = document.querySelector('[data-xray="overlay"]')?.shadowRoot?.activeElement as HTMLElement | null | undefined;
        return el ? { key: el.dataset.key!, ring: getComputedStyle(el).outlineStyle } : null;
      });
    const press = async (key: string) => {
      await page.keyboard.press(key);
      return focus();
    };

    it('opens, walks, chooses and backs out a level at a time', async () => {
      await open();
      await page.evaluate(() => document.querySelector<HTMLElement>('.b')!.focus());
      expect(await press('Tab')).toEqual({ key: 'totals', ring: 'solid' });
      const first = (await press('Enter'))!;
      expect(first.key).toMatch(/^entry:src\/ui\/Button\.tsx:12/);
      expect(first.ring).toBe('solid');
      expect(await page.locator('.totals').getAttribute('aria-expanded')).toBe('true');

      const second = (await press('ArrowDown'))!;
      expect(second.key).not.toBe(first.key);
      expect((await press('ArrowUp'))!.key).toBe(first.key);
      expect((await press('Tab'))!.key).toBe(second.key);
      const last = (await press('End'))!;
      const [entry, scroller] = [await box(`.entry >> nth=-1`), await box('.places')];
      expect(entry.y + entry.height).toBeLessThanOrEqual(scroller.y + scroller.height + 1);
      expect((await press('Home'))!.key).toBe(first.key);
      expect(last.key).not.toBe(first.key);

      expect((await press('Enter'))!.key).toBe(first.key);
      expect(await tag()).toBe('button.a');
      expect((await press('Tab'))!.key).toBe('step:parent');

      // The list, then the pin, then xray.
      await page.keyboard.press('Escape');
      expect(await page.locator('.list').isVisible()).toBe(false);
      expect(await state()).toBe('pinned');
      await page.keyboard.press('ArrowUp');
      expect(await tag()).toBe('main');
      await page.keyboard.press('Escape');
      expect(await state()).toBe('inspecting');
      expect(await active()).toBe(true);
      await page.keyboard.press('Escape');
      expect(await active()).toBe(false);
      expect(await page.evaluate(() => document.activeElement!.className)).toBe('b');
    });

    it('returns to the totals when the list closes, and keeps its place across a scan', async () => {
      await open();
      await press('Tab');
      await press('Enter');
      const at = await press('ArrowDown');
      await page.evaluate(() => (window as never as Tracked).__xray.refresh());
      await page.waitForFunction(() => (window as never as Tracked).states.filter((s) => s === 'done').length === 2);
      expect((await focus())!.key).toBe(at!.key);
      expect((await press('Escape'))!.key).toBe('totals');
    });

    it('is headings, lists and named buttons', async () => {
      await open();
      await keepChanging();
      await page.locator('.rescan').waitFor();
      await openList();
      expect(await page.getByRole('region', { name: 'Page findings' }).count()).toBe(1);
      expect(await page.getByRole('heading', { level: 2, name: 'Page findings' }).count()).toBe(1);
      expect(await page.getByRole('heading', { level: 3 }).count()).toBe(await page.locator('.place').count());
      const audit = await page.evaluate(() => {
        const root = document.querySelector('[data-xray="overlay"]')!.shadowRoot!;
        const buttons = [...root.querySelectorAll('button')];
        return {
          unnamed: buttons.filter((b) => !(b.getAttribute('aria-label') ?? b.textContent!).trim()).length,
          fakes: root.querySelectorAll('a, [onclick], [role="button"]').length,
          small: buttons.map((b) => b.getBoundingClientRect()).filter((r) => r.height && Math.min(r.width, r.height) < 24).length,
        };
      });
      expect(audit).toEqual({ unnamed: 0, fakes: 0, small: 0 });
    });
  });

  describe('on a phone', () => {
    const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

    it('is a sheet that makes way for the element, and comes back', async () => {
      await open(PHONE);
      await openList();
      const sheet = await box('.list');
      expect(sheet.width).toBe(366);
      expect(overlaps(sheet, await box('.toolbar'))).toBe(false);

      for (const [path, selector] of [['App.tsx:40', '.far'], ['Button.tsx:12', '.a'], ['App.tsx:20', '.typo']] as const) {
        await place(path).locator('.entry').tap();
        expect(await page.locator('.list').isVisible()).toBe(false);
        const [panel, target, bar] = [await box('.panel'), await box(selector), await box('.toolbar')];
        expect(target.y, selector).toBeGreaterThanOrEqual(0);
        expect(target.y + target.height, selector).toBeLessThanOrEqual(844);
        expect(overlaps(bar, target), selector).toBe(false);
        expect(overlaps(panel, target), selector).toBe(false);
        expect(overlaps(panel, bar), selector).toBe(false);
        const back = page.getByRole('button', { name: 'Back to page findings' });
        expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(40);
        await back.tap();
        expect(await page.locator('.list').isVisible()).toBe(true);
        expect(await page.locator('.panel').isVisible()).toBe(false);
      }
      const heights = await page.locator('.list button').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
      expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
    });

    it('backs out of the element, then the list, then xray', async () => {
      await open(PHONE);
      await openList();
      await place('Button.tsx:12').locator('.entry').tap();
      await page.keyboard.press('Escape');
      expect(await page.locator('.list').isVisible()).toBe(true);
      expect(await state()).toBe('inspecting');
      await page.keyboard.press('Escape');
      expect(await page.locator('.list').isVisible()).toBe(false);
      expect(await active()).toBe(true);
      await page.keyboard.press('Escape');
      expect(await active()).toBe(false);
    });
  });

  it('does not animate under reduced motion', async () => {
    await open({ reducedMotion: 'reduce' });
    await openList();
    const moving = await page.evaluate(() =>
      [...document.querySelector('[data-xray="overlay"]')!.shadowRoot!.querySelectorAll('*')].filter((el) => {
        const cs = getComputedStyle(el);
        return cs.animationName !== 'none' || cs.transitionDuration.split(',').some((d) => parseFloat(d) > 0);
      }).length,
    );
    expect(moving).toBe(0);
  });

  describe('where it sits', () => {
    const at = () =>
      page.evaluate(() => {
        const root = document.querySelector('[data-xray="overlay"]')!.shadowRoot!;
        const list = root.querySelector('.list')!.getBoundingClientRect();
        const bar = root.querySelector('.toolbar')!.getBoundingClientRect();
        const places = root.querySelector('.places')!;
        return {
          clear: list.top >= 0 && list.left >= 0 && list.right <= innerWidth && list.bottom <= (bar.top > innerHeight / 2 ? bar.top : innerHeight),
          gap: Math.round(bar.top - list.bottom),
          cut: places.scrollHeight - places.clientHeight > 1,
        };
      });
    const scrollTo = (end: number) =>
      page.evaluate(async (y) => {
        const places = document.querySelector('[data-xray="overlay"]')!.shadowRoot!.querySelector('.places')!;
        // What comes into view is laid out for the first time, which moves the end.
        for (let i = 0; i < 20; i++) {
          places.scrollTop = y;
          await new Promise(requestAnimationFrame);
        }
      }, end);

    const SCREENS = [[320, 568, true], [390, 844, true], [768, 1024, true], [1280, 800, false], [1920, 1080, false]] as const;
    for (const [width, height, hasTouch] of SCREENS) {
      it(`is clear of the toolbar and inside a ${width} by ${height} window, however long it is`, { timeout: 60_000 }, async () => {
        for (const n of [1, 5, 50, 2000]) {
          await open({ viewport: { width, height }, hasTouch, isMobile: hasTouch }, { html: many(n) });
          await page.locator('.toolbar[data-scan="done"]').waitFor({ timeout: 30_000 });
          await page.locator('.totals')[hasTouch ? 'tap' : 'click']();
          // Entries are laid out once they are seen, a frame or two after the list is placed.
          await scrollTo(0);
          const gap = width < 640 ? 8 : 12;
          const opened = await at();
          expect(opened, `${n}, opened`).toMatchObject({ clear: true, gap });
          if (n === 1) expect(opened.cut, 'one entry has to be scrolled to').toBe(false);
          await scrollTo(1e9);
          expect(await at(), `${n}, at the end`).toMatchObject({ clear: true, gap });
          await page.context().close();
        }
      });
    }
  });
});
