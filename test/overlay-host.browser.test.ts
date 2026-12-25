/**
 * The overlay on pages that make it hard to be there: ones that replace their body, open
 * native dialogs and popovers, transform or zoom the document, or read right to left.
 *
 * Everything here goes through real pointer and keyboard input. Skipped without Chromium
 * unless `XRAY_REQUIRE_BROWSER` is set.
 */
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { findChromium, openPage } from './browser';

const chromium = await findChromium();

const STYLE = `
  :root { --space-1: 4px; --space-2: 8px; --brand: rgb(10, 90, 200); --bg: rgb(255, 255, 255); --fg: rgb(10, 10, 10); }
  .dark { --space-1: 4px; --bg: rgb(20, 20, 20); --fg: rgb(250, 250, 250); --brand: rgb(90, 160, 250); }
  body { margin: 0; font: 16px/1.5 sans-serif; }
  .card { width: 200px; padding: 8px; color: rgb(120, 40, 160); background: var(--bg); }
  .far { position: absolute; top: 2000px; left: 40px; }
  .tall { height: 3000px; }
  dialog { width: 300px; } #inner { width: 200px; }
  [popover] { inset: 80px auto auto 80px; margin: 0; width: 260px; }`;

const doc = (body: string, { css = '', html = '' } = {}) =>
  `<!doctype html><html class="dark" ${html}><head><style>${STYLE}${css}</style></head><body>${body}</body></html>`;

const CARD = `<div class="card" id="c">card</div><div class="card far" id="far">far</div><div class="tall"></div>`;
const DIALOG = `<button id="page">page</button><div class="card" id="c" style="margin: 300px 0 0 900px">card</div>
  <dialog id="outer"><p class="card" id="in">inside</p><button id="ok">ok</button>
    <dialog id="inner"><p class="card" id="deep">deeper</p></dialog></dialog>`;

type Rect = { x: number; y: number; width: number; height: number };

// Each test here takes a second or so, and several times that on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

describe.skipIf(!chromium)('where the overlay lives', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium!.launch({ headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });
  afterEach(async () => {
    await page?.close();
  });

  const open = async (html: string, { start = true, width = 1280, height = 800 } = {}) => {
    page = await openPage(browser, html);
    await page.setViewportSize({ width, height });
    // Its `resize` event would otherwise reach xray after it starts, and set off a second scan.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    if (start) await page.evaluate(() => window.__xray!.start());
  };

  const active = () => page.evaluate(() => window.__xray!.active);
  const state = () => page.locator('.toolbar').getAttribute('data-state');
  const tag = () => page.locator('.panel .tag').textContent();
  const box = async (selector: string): Promise<Rect> => (await page.locator(selector).boundingBox())!;
  const isOpen = (id: string) =>
    page.evaluate((i) => document.getElementById(i)!.matches('[open], :popover-open'), id);
  /** The key of our control that has focus, or null when focus is the page's. */
  const focusKey = () =>
    page.evaluate(() => {
      let el = document.activeElement;
      while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
      return el instanceof HTMLElement ? (el.dataset.key ?? null) : null;
    });
  /** Where the pointer would land, rather than what Playwright is willing to click. */
  const press = async (selector: string) => {
    const { x, y, width, height } = await box(selector);
    await page.mouse.click(x + width / 2, y + height / 2);
  };
  const hover = async (selector: string) => {
    const { x, y } = await box(selector);
    await page.mouse.move(x + 6, y + 6, { steps: 2 });
    await page.locator('.panel').waitFor();
  };
  const onScreen = ({ x, y, width, height }: Rect, [w, h] = [1280, 800]) =>
    x >= 0 && y >= 0 && x + width <= w! && y + height <= h!;
  /** Every control of the panel, the list and the toolbar that is not the topmost thing at its own centre. */
  const covered = () =>
    page.evaluate(() => {
      const find = (from: Document | ShadowRoot): ShadowRoot | null => {
        const host = from.querySelector('[data-xray="overlay"]');
        if (host) return host.shadowRoot;
        for (const el of from.querySelectorAll('*')) {
          const hit = el.shadowRoot && find(el.shadowRoot);
          if (hit) return hit;
        }
        return null;
      };
      const root = find(document)!;
      return ['.toolbar', '.panel .close', '[data-key="exit"]', '[data-key="totals"]']
        .map((s) => [s, root.querySelector<HTMLElement>(s)] as const)
        .filter(([, el]) => el?.getClientRects().length)
        .filter(([, el]) => {
          const r = el!.getBoundingClientRect();
          const hit = root.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return !hit || !(el!.contains(hit) || hit === el);
        })
        .map(([s]) => s);
    });

  describe('when the page replaces its body', () => {
    const REPLACE: Record<string, () => void> = {
      'its contents': () => {
        document.body.innerHTML = '<button class="card" id="new">new</button>';
      },
      'the element': () => {
        const body = document.createElement('body');
        body.innerHTML = '<button class="card" id="new">new</button>';
        document.body.replaceWith(body);
      },
      'the element, through its parent': () => {
        const body = document.createElement('body');
        body.innerHTML = '<button class="card" id="new">new</button>';
        document.documentElement.replaceChild(body, document.body);
      },
      'everything under the root': () => {
        document.documentElement.innerHTML = `${document.head.outerHTML}<body><button class="card" id="new">new</button></body>`;
      },
      'the root as well': () => {
        const root = document.createElement('html');
        root.innerHTML = `${document.head.outerHTML}<body><button class="card" id="new">new</button></body>`;
        document.replaceChild(root, document.documentElement);
      },
    };
    for (const [what, replace] of Object.entries(REPLACE)) {
      it(`survives losing ${what}, with the list still open`, async () => {
        await open(doc(CARD));
        await page.locator('.totals').click();
        await press('#c');
        expect(await state()).toBe('pinned');

        // Checked before the browser can paint or deliver any input.
        const gap = await page.evaluate(async (run) => {
          (0, eval)(`(${run})()`);
          await Promise.resolve();
          return document.querySelectorAll('[data-xray="overlay"]').length;
        }, replace.toString());
        expect(gap).toBe(1);
        await page.locator('.panel').waitFor({ state: 'hidden' });
        expect(await state()).toBe('inspecting');
        expect(await page.locator('.list').isVisible()).toBe(true);
        expect(await covered()).toEqual([]);

        await page.evaluate(() => document.querySelector('#new')!.addEventListener('click', () => (document.title = 'heard')));
        await press('#new');
        expect(await tag()).toBe('button#new.card');
        expect(await page.title()).not.toBe('heard');
        await press('[data-key="exit"]');
        expect(await active()).toBe(false);
        expect(await page.locator('[data-xray]').count()).toBe(0);
        await press('#new');
        expect(await page.title()).toBe('heard');
      });
    }

    it('exits, rather than block a page that will not have it', async () => {
      await open(doc(CARD), { start: false });
      await page.evaluate(() => {
        new MutationObserver(() => document.querySelector('[data-xray="overlay"]')?.remove()).observe(document, {
          childList: true,
          subtree: true,
        });
        window.__xray!.start();
      });
      await expect.poll(active).toBe(false);
      expect(await page.locator('[data-xray]').count()).toBe(0);
    });
  });

  describe('with a modal dialog open', () => {
    const useEverything = async (target: string) => {
      await hover(target);
      await press(target);
      expect(await state()).toBe('pinned');
      expect(await covered()).toEqual([]);

      await press('.panel .token .copy');
      await expect.poll(() => page.locator('.live').textContent()).toMatch(/^Copied var\(--/);

      const before = await page.evaluate(() => document.documentElement.className);
      await press('.panel .chip[aria-pressed="false"]');
      expect(await page.evaluate(() => document.documentElement.className)).not.toBe(before);
      await press('.panel .chip[aria-pressed="false"]');

      await press('.totals');
      expect(await page.locator('.list').isVisible()).toBe(true);
      await press('.totals');
      expect(await page.locator('.list').isVisible()).toBe(false);
    };

    it('works by pointer, on a dialog opened after xray started', async () => {
      await open(doc(DIALOG));
      await page.evaluate(() => (document.getElementById('outer') as HTMLDialogElement).showModal());
      await useEverything('#in');
      expect(await isOpen('outer')).toBe(true);
      await press('[data-key="exit"]');
      expect(await active()).toBe(false);
      expect(await isOpen('outer')).toBe(true);
      expect(await page.locator('[data-xray]').count()).toBe(0);
    });

    it('works by keyboard, on a dialog that was already open', async () => {
      await open(doc(DIALOG), { start: false });
      const html = await page.evaluate(() => {
        (document.getElementById('outer') as HTMLDialogElement).showModal();
        const html = document.documentElement.outerHTML;
        window.__xray!.start();
        return html;
      });
      await press('#in');
      await page.keyboard.press('Tab');
      expect(await focusKey()).toMatch(/^step:/);
      for (let i = 0; i < 40 && (await focusKey()) !== 'exit'; i++) await page.keyboard.press('Tab');
      expect(await focusKey()).toBe('exit');
      await page.keyboard.press('Enter');
      expect(await active()).toBe(false);
      expect(await isOpen('outer')).toBe(true);
      expect(await page.evaluate(() => document.documentElement.outerHTML)).toBe(html);
    });

    it('follows nested dialogs in and out, and goes home after', async () => {
      await open(doc(DIALOG));
      await page.evaluate(() => (document.getElementById('outer') as HTMLDialogElement).showModal());
      await page.evaluate(() => (document.getElementById('inner') as HTMLDialogElement).showModal());
      await useEverything('#deep');
      await page.evaluate(() => (document.getElementById('inner') as HTMLDialogElement).close());
      await useEverything('#in');
      await page.evaluate(() => (document.getElementById('outer') as HTMLDialogElement).close());
      expect(await page.evaluate(() => document.querySelector('[data-xray="overlay"]')!.parentElement!.localName)).toBe('html');
      await useEverything('#c');
    });

    it('finds the topmost of dialogs that were nested before it started, whatever their order in the page', async () => {
      await open(doc(`<dialog id="inner"><p class="card" id="deep">deeper</p></dialog><dialog id="outer"><p class="card">x</p></dialog>`), { start: false });
      await page.evaluate(() => {
        for (const id of ['outer', 'inner']) (document.getElementById(id) as HTMLDialogElement).showModal();
        window.__xray!.start();
      });
      expect(await covered()).toEqual([]);
      await press('[data-key="exit"]');
      expect(await active()).toBe(false);
    });

    it.each(['close', 'remove'] as const)('stays usable after the dialog goes from under a pinned element: %s()', async (end) => {
      await open(doc(DIALOG));
      await page.evaluate(() => (document.getElementById('outer') as HTMLDialogElement).showModal());
      await press('#in');
      expect(await state()).toBe('pinned');
      await page.evaluate((end) => (document.getElementById('outer') as HTMLDialogElement)[end](), end);
      await page.locator('.box').waitFor({ state: 'hidden' });
      expect(await covered()).toEqual([]);
      await press('#c');
      expect(await tag()).toBe('div#c.card');
      await press('[data-key="exit"]');
      expect(await active()).toBe(false);
    });

    it('keeps the list open, scrolled and focused where it was', async () => {
      await open(doc(DIALOG + '<div popover="manual" id="note">note</div>' + Array.from({ length: 40 }, (_, i) => `<i class="r${i}" style="padding:${i + 9}px">x</i>`).join('') + `<style>${Array.from({ length: 40 }, (_, i) => `.r${i}{margin:${i + 1}px}`).join('')}</style>`));
      await page.waitForFunction(() => document.querySelector('[data-xray]')!.shadowRoot!.querySelector('[data-scan="done"]'));
      await page.locator('.totals').click();
      for (let i = 0; i < 25; i++) await page.keyboard.press('ArrowDown');
      const now = () => page.locator('.places').evaluate((el) => [el.scrollTop, (el.getRootNode() as ShadowRoot).activeElement?.textContent]);
      await page.waitForTimeout(100); // entries scrolled past are only now laid out
      const was = await now();
      expect(was[0]).toBeGreaterThan(50);
      // A manual popover changes what is on top, and nothing else.
      await page.evaluate(() => {
        document.getElementById('note')!.showPopover();
      });
      await page.waitForTimeout(50);
      expect(await now()).toEqual(was);
      expect(await covered()).toEqual([]);
    });

    it('reaches a dialog inside a shadow root', async () => {
      await open(doc(`<x-app></x-app><div class="card" id="c">card</div>`));
      await page.evaluate(() => {
        const root = document.querySelector('x-app')!.attachShadow({ mode: 'open' });
        root.innerHTML = '<dialog><p id="in" style="padding:8px">inside</p></dialog>';
        root.querySelector('dialog')!.showModal();
      });
      await press('#in');
      expect(await covered()).toEqual([]);
      await page.evaluate(() => document.querySelector('x-app')!.shadowRoot!.querySelector('dialog')!.close());
      await expect.poll(covered).toEqual([]);
      await press('[data-key="exit"]');
      expect(await active()).toBe(false);
      expect(await page.evaluate(() => document.querySelector('x-app')!.shadowRoot!.querySelectorAll('[data-xray]').length)).toBe(0);
    });
  });

  describe('with popovers', () => {
    const POPOVER = `<div class="card" id="c" style="margin-top:300px">card</div>
      <div popover id="po"><p class="card" id="in">pop</p><div popover id="sub"><p class="card" id="deep">sub</p></div></div>`;
    const show = (id: string) => page.evaluate((i) => document.getElementById(i)!.showPopover(), id);

    it('is above an open one, and pressing its controls does not close it', async () => {
      await open(doc(POPOVER));
      await page.evaluate(() => {
        // As big as the window, so nothing of ours can be clear of it.
        document.getElementById('po')!.style.cssText = 'inset:0;width:auto;height:auto';
      });
      await show('po');
      await press('#in');
      expect(await covered()).toEqual([]);
      await press('.panel .token .copy');
      await expect.poll(() => page.locator('.live').textContent()).toMatch(/^Copied/);
      expect(await isOpen('po')).toBe(true);
      await press('.totals');
      expect(await page.locator('.list').isVisible()).toBe(true);
      expect(await isOpen('po')).toBe(true);
      await press('[data-key="exit"]');
      expect(await active()).toBe(false);
      expect(await isOpen('po')).toBe(true);
    });

    it('keeps a chain of them open, and comes back when they close', async () => {
      await open(doc(POPOVER));
      await show('po');
      await show('sub');
      await press('#deep');
      await press('.panel .token .copy');
      expect([await isOpen('po'), await isOpen('sub')]).toEqual([true, true]);
      // There is no frame drawn without a toolbar.
      const visible = await page.evaluate(async () => {
        document.getElementById('po')!.hidePopover();
        await new Promise(requestAnimationFrame);
        return document.querySelector('[data-xray]')!.shadowRoot!.querySelector('.toolbar')!.getClientRects().length;
      });
      expect(visible).toBe(1);
      await press('#c');
      expect(await covered()).toEqual([]);
    });

    it('is above one inside a modal dialog', async () => {
      await open(doc(`<dialog id="outer"><p class="card">d</p><div popover id="po"><p class="card" id="in">pop</p></div></dialog>`));
      await page.evaluate(() => (document.getElementById('outer') as HTMLDialogElement).showModal());
      await show('po');
      await press('#in');
      expect(await covered()).toEqual([]);
      await press('.panel .token .copy');
      expect([await isOpen('po'), await isOpen('outer')]).toEqual([true, true]);
    });

    it('tells the page nothing about its own', async () => {
      await open(doc(CARD), { start: false });
      const heard = await page.evaluate(async () => {
        const heard: string[] = [];
        for (const type of ['toggle', 'beforetoggle', 'close', 'focus', 'blur']) document.addEventListener(type, () => heard.push(type), true);
        window.__xray!.start();
        await new Promise((r) => setTimeout(r, 200));
        const found = document.querySelectorAll('[popover], :popover-open').length;
        window.__xray!.stop();
        await new Promise((r) => setTimeout(r, 50));
        return [...heard, found];
      });
      expect(heard).toEqual([0]);
    });

    it('is above an element shown full screen', async () => {
      await open(doc(CARD));
      await page.evaluate(() => document.getElementById('c')!.requestFullscreen());
      await expect.poll(covered).toEqual([]);
      await page.evaluate(() => document.exitFullscreen());
      await expect.poll(() => page.evaluate(() => document.querySelector('[data-xray]')!.parentElement!.localName)).toBe('html');
      expect(await covered()).toEqual([]);
    });
  });

  /** The outline is on the element, and everything else is on screen at its own size. */
  const wellPlaced = async (width: number, height: number) => {
    const target = await box('#far');
    const outline = await box('.box');
    for (const key of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(outline[key] - target[key]), key).toBeLessThan(1);
    const panel = await box('.panel');
    const bar = await box('.toolbar');
    expect(onScreen(panel, [width, height]), JSON.stringify(panel)).toBe(true);
    expect(onScreen(bar, [width, height]), JSON.stringify(bar)).toBe(true);
    expect(panel.width).toBeCloseTo(Math.min(420, width - 24), 0);
    expect(bar.y + bar.height).toBeCloseTo(height - 12, 0);
    expect(bar.x + bar.width / 2).toBeCloseTo(width / 2, 0);
    expect(panel.y + panel.height).toBeLessThanOrEqual(bar.y);
    expect(await covered()).toEqual([]);
    if (width >= 768) {
      const apart = panel.x >= target.x + target.width || panel.x + panel.width <= target.x || panel.y >= target.y + target.height || panel.y + panel.height <= target.y;
      expect(apart).toBe(true);
    }
  };
  const inspectFar = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => document.getElementById('far')!.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(150);
    if ((await state()) !== 'pinned') await press('#far');
    expect(await tag()).toBe('div#far.card.far');
    await wellPlaced(width, height);
    if (width < 480) return; // the sheet moves out of the way of the tap, not of scrolling
    await page.mouse.move(2, 2);
    const was = (await box('#far')).y;
    await page.mouse.wheel(0, 90);
    await expect.poll(async () => was - (await box('#far')).y).toBeCloseTo(90, 0);
    await page.waitForTimeout(100);
    await wellPlaced(width, height);
  };

  describe('on a page whose root or body is transformed', () => {
    const EFFECTS = [
      'transform: translateZ(0)', 'filter: grayscale(1)', 'backdrop-filter: blur(1px)', 'perspective: 500px', 'contain: paint',
      'contain: layout', 'contain: strict; height: 3000px', 'will-change: transform', 'container-type: inline-size',
    ];
    for (const on of ['body', 'html']) {
      it.each(EFFECTS)(`is where it should be with %s on ${on}`, async (effect) => {
        await open(doc(CARD, { css: `${on} { ${effect} }` }));
        expect(onScreen(await box('.toolbar'))).toBe(true);
        await inspectFar(1280, 800);
      });
    }

    it('and at every width', async () => {
      await open(doc(CARD, { css: 'body { transform: translateZ(0) } html { filter: grayscale(1) }' }));
      for (const width of [320, 390, 768, 1280, 1920]) await inspectFar(width, 800);
    });
  });

  describe('on a zoomed page', () => {
    for (const [name, css] of Object.entries({
      'the root': 'html { zoom: 1.5 }',
      'the body': 'body { zoom: 0.75 }',
      both: 'html { zoom: 1.25 } body { zoom: 1.5 }',
      'an ancestor of the element': '#wrap { zoom: 2 }',
    })) {
      it(`is the right size and in the right place with zoom on ${name}`, async () => {
        await open(doc(`<div id="wrap">${CARD}</div>`, { css }));
        for (const width of [320, 390, 768, 1280, 1920]) await inspectFar(width, 800);
      });
    }

    it('keeps up when the zoom changes, and inside a zoomed dialog', async () => {
      await open(doc(CARD + DIALOG.replace('id="c"', '')));
      const { height } = await box('[data-key="exit"]');
      const same = async () => {
        expect((await box('[data-key="exit"]')).height).toBeCloseTo(height, 0);
        expect(onScreen(await box('.toolbar'))).toBe(true);
      };
      await page.evaluate(() => document.documentElement.style.setProperty('zoom', '1.5'));
      await page.waitForTimeout(50);
      await same();
      await page.evaluate(() => {
        const dialog = document.getElementById('outer') as HTMLDialogElement;
        dialog.style.setProperty('zoom', '0.5');
        dialog.showModal();
      });
      await page.waitForTimeout(50);
      await same();
      await page.evaluate(() => {
        (document.getElementById('outer') as HTMLDialogElement).close();
        document.documentElement.style.removeProperty('zoom');
      });
      await page.waitForTimeout(50);
      await same();
    });
  });

  describe('on a page with inherited styles of its own', () => {
    /** What a person reads, in the order it is painted: text runs by where they are on screen. */
    const painted = async () => {
      // Entries in the list are measured as they come into view, which takes it a frame or two.
      let last = await paintedNow();
      for (let i = 0; i < 20; i++) {
        await page.waitForTimeout(50);
        const next = await paintedNow();
        if (next.join() === last.join()) break;
        last = next;
      }
      return last;
    };
    const paintedNow = () =>
      page.evaluate(() => {
        const root = document.querySelector('[data-xray="overlay"]')!.shadowRoot!;
        const out: string[] = [];
        for (const part of root.querySelectorAll('.toolbar, .panel, .list')) {
          const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
          const origin = part.getBoundingClientRect();
          while (walker.nextNode()) {
            const node = walker.currentNode as Text;
            const el = node.parentElement!;
            if (!el.getClientRects().length || el.closest('.spoken')) continue;
            const { fontSize, writingMode, visibility, userSelect } = getComputedStyle(el);
            const range = document.createRange();
            const at = [...node.data].map((_, i) => {
              range.setStart(node, i);
              range.setEnd(node, i + 1);
              const r = range.getBoundingClientRect();
              return `${Math.round(r.x - origin.x)},${Math.round(r.y - origin.y)}`;
            });
            out.push([node.data, fontSize, writingMode, visibility, userSelect, at.join(' ')].join(' | '));
          }
        }
        return out;
      });
    const read = async (html: string) => {
      await open(html);
      await page.waitForFunction(() => document.querySelector('[data-xray]')!.shadowRoot!.querySelector('[data-scan="done"]'));
      const { x, y } = await box('#c');
      await page.mouse.click(x + 2, y + 2);
      const panel = await painted();
      await page.locator('.totals').click();
      const all = [...panel, ...(await painted())];
      await page.close();
      return all;
    };
    // The page's own box keeps its place whichever way the page runs, so only xray can differ.
    const FIXED = `#c { position: fixed; left: 40px; top: 40px; direction: ltr; writing-mode: horizontal-tb; font-size: 16px } .far, .tall { display: none }`;
    let plain: string[];

    it.each([
      ['dir="rtl" on the root', { html: 'dir="rtl"' }],
      ['direction and unicode-bidi on both', { css: 'html, body { direction: rtl; unicode-bidi: bidi-override }' }],
      ['a small root font size', { css: 'html { font-size: 62.5% }' }],
      ['a large root font size', { css: 'html { font-size: 200% }' }],
      ['vertical writing', { css: 'html, body { writing-mode: vertical-rl; text-orientation: upright }' }],
      ['text that cannot be selected or seen', { css: 'html, body { user-select: none; visibility: hidden; pointer-events: none; cursor: wait } #c { visibility: visible; pointer-events: auto }' }],
      ['custom properties of the same names', { css: '* { --sans: cursive; --mono: cursive; --text: red; --surface: red }' }],
      ['an inert, hidden-overflow body', { css: 'body { overflow: hidden; opacity: 0.2 }' }],
    ])('reads the same with %s', async (_, options) => {
      plain ??= await read(doc(CARD, { css: FIXED }));
      expect(plain.join('\n')).toContain('--');
      expect(await read(doc(CARD, { ...options, css: FIXED + ('css' in options ? options.css : '') }))).toEqual(plain);
    });

    it('can be used while the body is inert or not displayed', async () => {
      await open(doc(CARD));
      for (const attribute of ['inert', 'hidden']) {
        await page.evaluate((a) => document.body.toggleAttribute(a, true), attribute);
        expect(await covered()).toEqual([]);
        await press('.totals');
        expect(await page.locator('.list').isVisible()).toBe(true);
        await press('.totals');
        await page.evaluate((a) => document.body.toggleAttribute(a, false), attribute);
      }
    });
  });

  it('still works in a browser without popovers or currentCSSZoom', async () => {
    await open(doc(CARD, { css: 'body { transform: translateZ(0) }' }), { start: false });
    await page.evaluate(() => {
      delete (HTMLElement.prototype as Partial<HTMLElement>).showPopover;
      delete (Element.prototype as { currentCSSZoom?: number }).currentCSSZoom;
      window.__xray!.start();
    });
    await inspectFar(1280, 800);
    await press('[data-key="exit"]');
    expect(await active()).toBe(false);
    expect(await page.locator('[data-xray]').count()).toBe(0);
  });

  it('leaves the document as it found it, wherever it had moved to', async () => {
    await open(doc(DIALOG + `<div popover id="po"><p>pop</p></div>`), { start: false });
    const [before, after] = await page.evaluate(async () => {
      const outer = document.getElementById('outer') as HTMLDialogElement;
      const before = document.documentElement.outerHTML;
      const wait = () => new Promise((r) => setTimeout(r, 60));
      window.__xray!.start();
      outer.showModal();
      await wait();
      outer.close();
      document.getElementById('po')!.showPopover();
      await wait();
      window.__xray!.stop();
      document.getElementById('po')!.hidePopover();
      const after = document.documentElement.outerHTML;
      // And it does not come back.
      outer.showModal();
      await wait();
      outer.close();
      return [before, `${after}${document.querySelectorAll('[data-xray]').length}`];
    });
    expect(after).toBe(`${before}0`);
  });
});
