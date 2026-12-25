/**
 * Reading what an element renders in another variant, by putting the page into it.
 *
 * Nothing is painted in between, so what is checked here is everything else a page could
 * notice: where it is scrolled to, what it hears, and what it keeps hold of afterwards.
 * Then that the answer is right however the theme is written.
 */
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Finding } from '../src/client/analyse';
import type { TokenResolver } from '../src/client/tokens';
import { findChromium, openPage } from './browser';

const chromium = await findChromium();

const LIGHT = '--background: #fff; --foreground: #111; --border: #ccc; --ring: #36c;';
const DARK = '--background: #111; --foreground: #eee; --border: #333; --ring: #69f;';
const DENSITY = `:root { --spacing-1: 16px; --size-row: 60px; --spacing-3: 32px }
  .compact { --spacing-1: 4px; --size-row: 20px; --spacing-3: 8px }`;
const ROWS = '<div class="row">row</div>'.repeat(60);

declare global {
  interface Window {
    gc(): void;
  }
}

describe.skipIf(!chromium)('the page in another variant, in a real browser', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium!.launch({ headless: true, args: ['--js-flags=--expose-gc', '--enable-precise-memory-info'] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });
  afterEach(async () => {
    await page?.close();
  });

  const open = async (css: string, body: string, attrs = '', colorScheme: 'light' | 'dark' = 'light') => {
    page = await openPage(browser, `<!doctype html><html ${attrs}><head><style>${css}</style></head><body>${body}</body></html>`, [], { colorScheme });
  };
  const find = (prop = 'background-color', selector = '#t'): Promise<Finding | undefined> =>
    page.evaluate(
      ([prop, selector]) => window.__xray!.inspect(document.querySelector(selector!)!).findings.find((f) => f.prop === prop),
      [prop, selector],
    );

  describe('leaves the page scrolled where it was', () => {
    const SCROLLER = `#scroller { height: 300px; overflow: auto } .row { height: 60px }`;
    const BODY = `<div id="scroller">${ROWS}<p class="card" id="inner">card</p></div>${ROWS}<p class="card" id="t">card</p>`;

    it.each<[string, string]>([
      ['a density with shorter rows', `${DENSITY} .row { height: var(--size-row) } .card { padding: 16px } .compact .card { padding: 4px }`],
      [
        'properties that are laid out',
        `${DENSITY} .row { height: var(--size-row) } .card { position: relative; width: 16px; height: 60px; top: 32px; margin: 16px; padding: 10%; min-height: 16px }
         .compact .card { width: 4px; height: 20px; top: 8px; margin: 5%; padding: 4px; min-height: 4px }`,
      ],
      ['a theme on <html> with shorter rows', `:root { ${LIGHT} } html.dark { ${DARK} } .dark .row { height: 20px } .card { background: #fff } .dark .card { background: #111 }`],
      [
        'the system colour scheme with shorter rows',
        `:root { ${LIGHT} } .card { background: #fff; width: 100px } @media (prefers-color-scheme: dark) { :root { ${DARK} } .row { height: 20px } .card { background: #111; width: 50px } }`,
      ],
      [
        'a container query on the element',
        `:root { ${LIGHT} } html.dark { ${DARK} } .dark .row { height: 20px } body { container-type: inline-size } .card { background: #fff } .dark .card { background: #111 }
         @container (min-width: 10px) { .card { color: #111 } }`,
      ],
      [
        // Which has the browser lay out everything to answer for anything.
        'an animation inside a container',
        `:root { ${LIGHT} } html.dark { ${DARK} } .dark .row { height: 20px } .card { background: #fff; animation: spin 1s infinite } .dark .card { background: #111 }
         @keyframes spin { to { opacity: .5 } } #scroller { container-type: inline-size } @container (min-width: 10px) { .row { color: #111 } }`,
      ],
      [
        'a container query on the scroller',
        `:root { ${LIGHT} } @media (prefers-color-scheme: dark) { :root { ${DARK} } .row { height: 20px } } #scroller { container-type: size }
         .card { background: #fff } @container (min-width: 10px) { .card { color: #111 } }`,
      ],
      [
        'anchor positioning',
        `:root { ${LIGHT} } html.dark { ${DARK} } .dark .row { height: 20px } #scroller { anchor-name: --a }
         .card { background: #fff; position: absolute; top: anchor(--a bottom) } .dark .card { background: #111 }`,
      ],
    ])('%s', async (_, css) => {
      await open(`${SCROLLER} ${css}`, BODY);
      const result = await page.evaluate(async () => {
        const scroller = document.querySelector('#scroller')!;
        const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
        window.scrollTo(0, 1e6);
        scroller.scrollTop = 1e6;
        await settle();
        const events: string[] = [];
        document.addEventListener('scroll', (e) => events.push(e.target === document ? 'window' : 'scroller'), true);
        const where = () => [window.scrollY, scroller.scrollTop];
        const before = where();
        const after: Record<string, number[]> = {};
        const check = async (name: string, run: () => unknown) => {
          await run();
          await settle();
          after[name] = where();
        };
        const xray = window.__xray!;
        await check('inspect', () => document.querySelectorAll('.card, .row').forEach((el) => xray.inspect(el)));
        await check('record', () => (xray.refresh(), xray.record({ perSource: Infinity })));
        await check('recordAsync', () => (xray.refresh(), xray.recordAsync({ perSource: Infinity, sliceMs: 0 })));
        xray.refresh();
        await check('start', async () => {
          xray.start();
          await new Promise((resolve) => setTimeout(resolve, 300));
        });
        await check('hover', () => {
          const { x, y } = document.querySelector('#t')!.getBoundingClientRect();
          document.querySelector('#t')!.dispatchEvent(new MouseEvent('mousemove', { clientX: x + 2, clientY: y + 2, bubbles: true }));
        });
        xray.stop();
        return { before, after, events, kinds: xray.record().findings.length };
      });
      expect(result.before.every((y) => y > 1000)).toBe(true);
      for (const now of Object.values(result.after)) expect(now).toEqual(result.before);
      expect(result.events).toEqual([]);
      expect(result.kinds).toBeGreaterThan(0);
    }, 30_000);

    it('and still judges the properties that are laid out', async () => {
      await open(
        `${DENSITY} .a { width: 60px; height: 60px } .compact .a { width: 20px } .b { width: 60px } .compact .b { width: 25% }`,
        '<p class="a" id="t"></p><p class="b"></p>',
      );
      expect(await find('width')).toMatchObject({ kind: 'literal', message: expect.not.stringContaining('own rules') });
      expect(await find('height')).toMatchObject({ kind: 'variant-locked', variants: { wrongIn: ['compact'] } });
      expect(await find('width', '.b')).toMatchObject({ kind: 'literal', message: expect.stringContaining("In compact the page's own rules make it 25%") });
    });

    it('and still judges what is inside a container', async () => {
      const css = `:root { ${LIGHT} } html.dark { ${DARK} } main { container-type: inline-size } p { background: #fff } .dark #u { background: #18181b }
        @container (min-width: 10px) { p { color: #111 } } .over { --background: #fff }`;
      await open(css, '<main><p id="t"></p><p id="u"></p><div class="over"><p id="v"></p></div></main>');
      expect(await find()).toMatchObject({ kind: 'variant-locked', variants: { wrongIn: ['dark'] } });
      expect(await find('background-color', '#u')).toMatchObject({ kind: 'literal', message: expect.stringContaining('In dark') });
    });

    describe('where asking for a style lays the page out', () => {
      const CONTAINED = `:root { ${LIGHT} } html.dark { ${DARK} } .dark .row { height: 20px } main { container-type: inline-size }
        #t, .card { background: #fff } @container (min-width: 10px) { #t { color: #111 } }`;
      const DENSE = `:root { --spacing-1: 16px; --size-row: 60.4px; --spacing-3: 32px } .compact { --spacing-1: 4px; --size-row: 20.2px; --spacing-3: 8px }
        .row { height: var(--size-row) } main { container-type: inline-size } #t { padding: 16px } .compact .card { padding: 4px } @container (min-width: 10px) { #t { color: #111 } }`;
      // Rows above, inside and below, so that whichever is in view something above it changes height.
      const LAYERS = `<main>${ROWS}<div id="scroller">${ROWS}<p class="card">card</p></div>${ROWS}<p class="card" id="t">card</p></main>`;

      const scrolledTo = (top: number) =>
        page.evaluate(async (top) => {
          window.scrollTo({ top, behavior: 'instant' });
          document.querySelector('#scroller')!.scrollTo({ top, behavior: 'instant' });
          await new Promise((resolve) => setTimeout(resolve, 150));
          return [window.scrollY, document.querySelector('#scroller')!.scrollTop];
        }, top);

      /** Long enough for xray to know that nothing is on its way anywhere. */
      const listened = () =>
        page.evaluate(async () => {
          window.__xray!.diagnose();
          for (let i = 0; i < 3; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
        });

      it.each<[string, (page: Page) => Promise<unknown>]>([
        ['inspect()', async (page) => (await listened(), page.evaluate(() => window.__xray!.inspect(document.querySelector('#t')!).findings))],
        ['record()', async (page) => (await listened(), page.evaluate(() => window.__xray!.record().findings))],
        ['recordAsync()', (page) => page.evaluate(async () => (await window.__xray!.recordAsync()).findings)],
        [
          'start() and hover',
          (page) =>
            page.evaluate(async () => {
              const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
              window.__xray!.start();
              await wait(400);
              const el = document.querySelector('#t')!;
              const { x, y } = el.getBoundingClientRect();
              el.dispatchEvent(new MouseEvent('mousemove', { clientX: x + 2, clientY: y + 2, bubbles: true }));
              await wait(200);
              const { findings, warnings } = window.__xray!.inspect(el);
              window.__xray!.stop();
              return warnings.some((w) => w.includes('not checked')) ? warnings : findings;
            }),
        ],
      ])('is as sure as at the top when first looking at a scrolled page: %s', async (_, look) => {
        await open(`${SCROLLER} ${CONTAINED}`, LAYERS);
        const before = await scrolledTo(1e6);
        expect(before.every((y) => y > 2000)).toBe(true);
        expect(await look(page)).toContainEqual(expect.objectContaining({ prop: 'background-color', kind: 'variant-locked', severity: 'high' }));
        await page.waitForTimeout(60);
        expect(await page.evaluate(() => [window.scrollY, document.querySelector('#scroller')!.scrollTop])).toEqual(before);
      });

      it.each([
        ['at the end', 1e6, ''],
        ['part of the way, with scroll anchoring', 2600.5, ''],
        ['part of the way, without', 2600.5, 'html, #scroller { overflow-anchor: none }'],
        ['with smooth scrolling asked for', 1e6, 'html, #scroller { scroll-behavior: smooth }'],
      ])('puts back what a shorter density clamps: %s', async (_, top, css) => {
        await open(`${SCROLLER} ${DENSE} ${css}`, LAYERS);
        const before = await scrolledTo(top);
        await listened();
        expect(before.every((y) => y > 2000)).toBe(true);
        const result = await page.evaluate(async () => {
          const scroller = document.querySelector('#scroller')!;
          const where = () => [window.scrollY, scroller.scrollTop];
          const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
          const events: string[] = [];
          for (const type of ['scroll', 'scrollend']) {
            document.addEventListener(type, (e) => events.push(`${type} ${e.target === document ? 'window' : 'scroller'} ${where()}`), true);
          }
          const { findings, warnings } = window.__xray!.inspect(document.querySelector('#t')!);
          const positions = [where()];
          for (let i = 0; i < 2; i++) positions.push((await frame(), where()));
          await new Promise((resolve) => setTimeout(resolve, 200));
          positions.push(where());
          return { kind: findings.find((f) => f.prop.startsWith('padding'))?.kind, warnings: warnings.filter((w) => w.includes('not checked')), positions, events };
        });
        expect(result).toMatchObject({ kind: 'variant-locked', warnings: [] });
        for (const now of result.positions) expect(now).toEqual(before);
        // At most one of each for either scroller, and only ever at the place it already was.
        expect(new Set(result.events).size).toBe(result.events.length);
        for (const event of result.events) expect(event.endsWith(` ${before}`)).toBe(true);
      });

      it('shows what watches the scroll position nothing but where it was', async () => {
        const css = `${SCROLLER} ${CONTAINED} h2 { position: sticky; top: 0; height: 30px; margin: 0 } #bar { position: fixed; top: 0; width: 10px; height: 10px; animation: grow linear; animation-timeline: scroll(root) }
          @keyframes grow { from { opacity: 0 } to { opacity: 1 } }`;
        await open(css, LAYERS.replace('<main>', '<div id="bar"></div><main><h2>title</h2>'));
        const before = await scrolledTo(3000);
        await listened();
        const result = await page.evaluate(async () => {
          const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
          const state = () => [getComputedStyle(document.querySelector('#bar')!).opacity, document.querySelector('h2')!.getBoundingClientRect().top];
          const crossings: string[] = [];
          const watching = new IntersectionObserver((entries) => crossings.push(...entries.map((e) => `${e.target.className}#${e.target.id} ${e.isIntersecting}`)));
          document.querySelectorAll('.row, .card').forEach((el) => watching.observe(el));
          await settle();
          crossings.length = 0;
          const was = state();
          const { kind } = window.__xray!.inspect(document.querySelector('#t')!).findings[0]!;
          const straightAfter = state();
          await settle();
          return { crossings, was, straightAfter, later: state(), kind };
        });
        expect(result.kind).toBe('variant-locked');
        expect(Number(result.was[0])).toBeGreaterThan(0.1);
        expect(result.crossings).toEqual([]);
        expect(result.straightAfter).toEqual(result.was);
        expect(result.later).toEqual(result.was);
        expect(await page.evaluate(() => window.scrollY)).toBe(before[0]);
      });

      const judge = () =>
        page.evaluate(() => {
          const { findings, warnings } = window.__xray!.inspect(document.querySelector('#t')!);
          return [findings.find((f) => f.prop === 'background-color')!.kind, warnings.filter((w) => w.includes('not checked'))];
        });

      it('leaves a page alone that snaps, and says so, until it is back at the start', async () => {
        await open(`${SCROLLER} ${CONTAINED} #scroller { scroll-snap-type: y mandatory } .row { scroll-snap-align: start }`, LAYERS);
        const before = await scrolledTo(1500);
        await listened();
        expect(await judge()).toEqual(['literal', [expect.stringContaining('snaps into place')]]);
        await page.waitForTimeout(60);
        expect(await page.evaluate(() => [window.scrollY, document.querySelector('#scroller')!.scrollTop])).toEqual(before);
        await page.evaluate(() => (document.querySelector('#scroller')!.scrollTop = 0));
        expect(await judge()).toEqual(['variant-locked', []]);
      });

      it('leaves a page alone that is on its way somewhere, and says so, until it is there', async () => {
        await open(`${SCROLLER} ${CONTAINED}`, LAYERS);
        await scrolledTo(1e6);
        await listened();
        const during = await page.evaluate(async () => {
          window.scrollTo({ top: 500, behavior: 'smooth' });
          await new Promise((resolve) => setTimeout(resolve, 100));
          const { findings, warnings } = window.__xray!.inspect(document.querySelector('#t')!);
          return { at: window.scrollY, kind: findings.find((f) => f.prop === 'background-color')!.kind, warnings: warnings.filter((w) => w.includes('not checked')) };
        });
        expect(during.at).toBeGreaterThan(500);
        expect(during).toMatchObject({ kind: 'literal', warnings: [expect.stringContaining('was being scrolled')] });
        await page.waitForFunction(() => window.scrollY === 500, null, { timeout: 5000 });
        await page.waitForTimeout(150);
        expect(await judge()).toEqual(['variant-locked', []]);
        expect(await page.evaluate(() => window.scrollY)).toBe(500);
      });

      it.each([
        ['nothing is moving', false],
        ['something is', true],
      ])('does not take a page for still that it has only just started listening to, when %s', async (_, smooth) => {
        await open(`${SCROLLER} ${CONTAINED}`, LAYERS);
        const [bottom] = await scrolledTo(1e6);
        const first = await page.evaluate(async (smooth) => {
          if (smooth) {
            window.scrollTo({ top: 500, behavior: 'smooth' });
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          // Nothing has been asked of xray before this.
          const at = window.scrollY;
          const { findings, warnings } = window.__xray!.inspect(document.querySelector('#t')!);
          return { stayed: window.scrollY === at, kind: findings.find((f) => f.prop === 'background-color')!.kind, warnings: warnings.filter((w) => w.includes('not checked')) };
        }, smooth);
        expect(first).toEqual({ stayed: true, kind: 'literal', warnings: [expect.stringContaining('only just started')] });
        if (smooth) {
          // It gets there, and by then there is no doubt.
          await page.waitForFunction(() => window.scrollY === 500, null, { timeout: 5000 });
          await page.waitForTimeout(150);
        } else await listened();
        expect(await judge()).toEqual(['variant-locked', []]);
        expect(await page.evaluate(() => window.scrollY)).toBe(smooth ? 500 : bottom);
      });

      it('does not leave the panel unsure of what the mouse was moving over when xray was started', async () => {
        await open(`${SCROLLER} ${CONTAINED}`, LAYERS);
        await scrolledTo(1e6);
        const stale = await page.evaluate(async () => {
          const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
          const el = document.querySelector('#t')!;
          const { x, y } = el.getBoundingClientRect();
          const isSure = () => {
            const panel = document.querySelector('[data-xray]')!.shadowRoot!.querySelector('.panel')!.textContent!;
            return panel.includes('Locked') && !panel.includes('not checked');
          };
          let stale = 0;
          for (let i = 0; i < 60; i++) {
            await wait(i % 17); // anywhere in a frame
            window.__xray!.start();
            el.dispatchEvent(new MouseEvent('mousemove', { clientX: x + 2, clientY: y + 2, bubbles: true }));
            const until = performance.now() + 1500;
            while (!isSure() && performance.now() < until) await wait(20);
            if (!isSure()) stale++;
            window.__xray!.stop();
          }
          return stale;
        });
        expect(stale).toBe(0);
      }, 120_000);

      it('goes over a pinned element again once the page has stopped scrolling, and says "Pinned" once', async () => {
        await open(`${SCROLLER} ${CONTAINED}`, LAYERS);
        await scrolledTo(1e6);
        await page.evaluate(() => window.__xray!.start());
        await page.locator('.toolbar[data-scan="done"]').waitFor();
        const during = await page.evaluate(async () => {
          const root = document.querySelector('[data-xray]')!.shadowRoot!;
          const live = root.querySelector('.live')!;
          const said: string[] = ((window as never as { said: string[] }).said = []);
          new MutationObserver(() => said.push(live.textContent!)).observe(live, { childList: true, characterData: true, subtree: true });
          window.scrollTo({ top: 500, behavior: 'smooth' });
          // Until it is under way, however long that takes.
          const from = window.scrollY;
          while (window.scrollY === from) await new Promise((resolve) => requestAnimationFrame(resolve));
          // Or it would have it all from the scan.
          window.__xray!.refresh();
          window.__xray!.pin(document.querySelector('#t')!);
          return { panel: root.querySelector('.panel')!.textContent, at: window.scrollY };
        });
        expect(during.at).toBeGreaterThan(500);
        expect(during.panel).toContain('was being scrolled');
        expect(during.panel).not.toContain('Locked');
        await expect.poll(() => page.locator('.panel').textContent(), { timeout: 5000 }).toContain('Locked');
        expect(await page.locator('.panel').textContent()).not.toContain('not checked');
        // Not before it was there, and not by stopping it on the way.
        expect(await page.evaluate(() => window.scrollY)).toBe(500);
        expect(await page.evaluate(() => (window as never as { said: string[] }).said)).toEqual([expect.stringMatching(/^Pinned p#t/)]);
      });

      it('does not keep a sweep waiting for a page that draws no frames, or for one that was stopped', async () => {
        await open(`${SCROLLER} ${CONTAINED}`, LAYERS);
        await scrolledTo(1e6);
        const seen = await page.evaluate(async () => {
          window.requestAnimationFrame = () => 0; // as in a frame that is out of view
          const { findings, warnings } = await window.__xray!.recordAsync();
          const kinds = [...new Set(findings.filter((f) => f.prop === 'background-color').map((f) => f.kind))];
          window.__xray!.invalidate();
          const sweep = window.__xray!.recordAsync().then(
            () => 'finished',
            (error) => error.name,
          );
          window.__xray!.stop();
          return { kinds, warnings: warnings.filter((w) => w.includes('not checked')), stopped: await Promise.race([sweep, new Promise((resolve) => setTimeout(resolve, 100, 'waiting'))]) };
        });
        expect(seen).toEqual({ kinds: ['variant-locked'], warnings: [], stopped: 'AbortError' });
      }, 10_000);

      it('gives up on it once something would not go back', async () => {
        await open(`${SCROLLER} ${CONTAINED}`, LAYERS);
        await scrolledTo(1e6);
        await listened();
        // A page that patches scrolling, as smooth-scroll libraries do.
        await page.evaluate(() => (Element.prototype.scrollTo = () => {}));
        await judge();
        await page.evaluate(() => {
          window.scrollTo({ top: 1e6, behavior: 'instant' });
          window.__xray!.refresh();
        });
        const there = await page.evaluate(() => window.scrollY);
        expect(await judge()).toEqual(['literal', [expect.stringContaining('could not put it back')]]);
        expect(await page.evaluate(() => window.scrollY)).toBe(there);
      });
    });
  });

  describe('a theme only its own element can match', () => {
    it.each([
      ['.dark', 'html', 'class="dark"'],
      ['html.dark', 'html', 'class="dark"'],
      [':root.dark', 'html', 'class="dark"'],
      [':root[data-theme=dark]', 'html', 'data-theme="dark"'],
      ['html:is(.dark)', 'html', 'class="dark"'],
      ['body.dark', 'body', 'class="dark"'],
      ['main.dark', 'main', 'class="dark"'],
      ['#app.dark', 'main', 'class="dark"'],
      ['#app[data-theme=dark]', 'main', 'data-theme="dark"'],
      ['body > .dark', 'main', 'class="dark"'],
      ['html.dark main', 'html', 'class="dark"'],
    ])('is seen from either side: %s', async (selector, on, attribute) => {
      const css = `:root { ${LIGHT} } ${selector} { ${DARK} } #t { background: #fff } #u { background: #111 }`;
      const judge = async (named: boolean) => {
        const at = (name: string) => (named && on === name ? attribute : '');
        const html = `<!doctype html><html ${at('html')}><head><style>${css}</style></head><body ${at('body')}>
          <main id="app" ${at('main')}><p id="t"></p><p id="u"></p></main></body></html>`;
        page = await openPage(browser, html);
        const before = await page.content();
        const findings = [await find(), await find('background-color', '#u')];
        expect(await page.content()).toBe(before);
        await page.close();
        return findings;
      };
      const [white, black] = await judge(false);
      expect(white).toMatchObject({ kind: 'variant-locked', severity: 'high', variants: { active: 'base', wrongIn: ['dark'] } });
      expect(black!.message).toContain('It is --background at dark.');
      const [whiteInDark, blackInDark] = await judge(true);
      expect(blackInDark).toMatchObject({ kind: 'variant-locked', severity: 'high', variants: { active: 'dark', wrongIn: ['base'] } });
      expect(whiteInDark).toMatchObject({ kind: 'variant-locked', severity: 'high', variants: { active: 'dark', wrongIn: ['dark'] } });
    });

    it.each([
      ['light beside base', `:root, .light { ${LIGHT} } .dark { ${DARK} }`, 'light', 'rgb(255, 255, 255)'],
      ['a third theme', `:root { ${LIGHT} } .dark { ${DARK} } .dim { --background: #223; --foreground: #dde; --border: #445; --ring: #99f }`, 'dim', 'rgb(34, 34, 51)'],
      ['a third only <html> can match', `:root { ${LIGHT} } .dark { ${DARK} } html.dim { --background: #223; --foreground: #dde; --border: #445; --ring: #99f }`, 'dim', 'rgb(34, 34, 51)'],
    ])('reads the base variant from under a theme: %s', async (_, css, third, value) => {
      await open(`${css} #t { background: #111 }`, '<p id="t"></p>', 'class="dark"');
      const { variants } = (await find())!;
      expect(variants!.values.map((v) => [v.label, v.value])).toEqual(
        expect.arrayContaining([['base', 'rgb(255, 255, 255)'], ['dark', 'rgb(17, 17, 17)'], [third, value]]),
      );
      expect(variants!.wrongIn.sort()).toEqual(['base', third].sort());
    });

    it.each([
      ['a rule', '.over { --background: #fff }', '<div class="over"><p id="v"></p></div>'],
      ['a rule on the element', '#v { --background: #fff }', '<p id="v"></p>'],
      ['a rule for dark alone', '.dark .over { --background: #fff }', '<div class="over"><p id="v"></p></div>'],
      ['a rule for dark in :where()', '.over:where(.dark, .dark *) { --background: #fff }', '<div class="over"><p id="v"></p></div>'],
      ['a style attribute', '', '<div style="--background: #fff"><p id="v"></p></div>'],
    ])('is not taken for wrong where a token keeps its light value in dark: by %s', async (_, css, body) => {
      await open(`:root { ${LIGHT} } .dark { ${DARK} } #t, #v { background: #fff } ${css}`, `<p id="t"></p>${body}`);
      expect(await find()).toMatchObject({ kind: 'variant-locked' });
      expect(await find('background-color', '#v')).toMatchObject({ kind: 'literal' });
    });

    it('reads the base variant from under two themes', async () => {
      const css = `:root { ${LIGHT} } .light { ${LIGHT} } .dark { ${DARK} } #t { background: #fff }`;
      await open(css, '<div class="light"><p id="t"></p></div>', 'class="dark"');
      expect((await find())!.variants).toMatchObject({ active: 'light', wrongIn: ['dark'] });
    });

    it('reads where a registered token is going, not where it is coming from', async () => {
      const css = `@property --background { syntax: "<color>"; inherits: true; initial-value: red }
        :root { ${LIGHT} --surface: var(--background) } html.dark { ${DARK} } html { transition: --background .3s }
        #t { background: #fff } #u { background: #fff } .dark #u { background: var(--background) }`;
      await open(css, '<p id="t"></p><p id="u"></p>');
      expect(await find()).toMatchObject({ kind: 'variant-locked', variants: { wrongIn: ['dark'] } });
      expect(await find('background-color', '#u')).toMatchObject({ kind: 'literal' });
      const surface = await page.evaluate(() => {
        const { resolver } = window.__xray as never as { resolver: TokenResolver };
        return Object.fromEntries(resolver.acrossAxis(document.querySelector('#t')!, '--surface', resolver.axes[0]!));
      });
      expect(surface).toEqual({ ':root': 'rgb(255, 255, 255)', '.dark': 'rgb(17, 17, 17)' });
      // The page did not start moving either.
      expect(await page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--background'))).toBe('rgb(255, 255, 255)');
    });
  });

  describe('what the page can hear', () => {
    it('says nothing to a component through its slot', async () => {
      await open(`:root { ${LIGHT} } .dark { ${DARK} } x-tabs { display: block; background: #fff }`, '<x-tabs id="t"><p>a</p></x-tabs>');
      const result = await page.evaluate(async () => {
        const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
        let heard = 0;
        customElements.define('x-tabs', class extends HTMLElement {
          constructor() {
            super();
            this.attachShadow({ mode: 'closed' }).innerHTML = '<slot></slot>';
          }
        });
        const open = document.createElement('div');
        open.attachShadow({ mode: 'open' }).innerHTML = '<slot></slot>';
        open.style.background = '#fff';
        document.body.append(open);
        open.shadowRoot!.addEventListener('slotchange', () => heard++);
        const seen = new MutationObserver(() => {});
        await settle();
        heard = 0;
        seen.observe(document.body, { childList: true, subtree: true });
        const kinds = [document.querySelector('#t')!, open].map((el) => window.__xray!.inspect(el).findings[0]!.kind);
        const inserted = seen.takeRecords().length;
        await settle();
        return { heard, inserted, kinds };
      });
      expect(result).toEqual({ heard: 0, inserted: 0, kinds: ['variant-locked', 'variant-locked'] });
    });

    /**
     * A form answers for its controls before it answers for itself, whatever they are called:
     * with an `<input name="parentElement">` inside, `form.parentElement` is that input, whose
     * own parent is the form, and walking up from it never ends. So this takes every name a
     * form has anything under, rather than the ones known to be read today.
     */
    it('is the same whatever the controls of a form are called', async () => {
      const css = `:root { ${LIGHT} } form { padding: 1px; background: #111 } form.dark { ${DARK} } label { background: #111 } form.dark .own { color: #eee }`;
      await open(css, '<main></main>');
      const names = await page.evaluate(() => {
        const all = new Set<string>();
        for (let proto = HTMLFormElement.prototype; proto; proto = Object.getPrototypeOf(proto)) {
          for (const name of Object.getOwnPropertyNames(proto)) all.add(name);
        }
        return [...all];
      });
      expect(names.length).toBeGreaterThan(250);
      expect(names).toEqual(expect.arrayContaining(['parentElement', 'attributes', 'style', 'getRootNode', 'appendChild', 'scrollTop']));

      const judge = (controls: string[]) => {
        const judged = page.evaluate((controls) => {
          const main = document.querySelector('main')!;
          main.innerHTML = `<form class="dark"><label id="t">a</label><p><label class="own">b</label></p>${controls.map((name) => `<input name="${name}">`).join('')}</form>`;
          const before = main.innerHTML;
          const xray = window.__xray!;
          const reports = ['form', '#t', '.own'].map((selector) => {
            const { signature: _, ...report } = xray.inspect(document.querySelector(selector)!);
            return report;
          });
          const { findings, warnings, scanned } = xray.record();
          return JSON.stringify({ reports, findings, warnings, elements: scanned.elements, same: main.innerHTML === before });
        }, controls);
        // A page that hangs never answers, and what is wanted then is the name.
        const late = new Promise<string>((resolve) => setTimeout(() => resolve(`no answer with ${controls.slice(0, 3)}`), 8000));
        return Promise.race([judged, late]);
      };
      const plain = await judge(['harmless']);
      expect(JSON.parse(plain)).toMatchObject({ warnings: [], same: true, reports: [{}, { findings: [{ kind: 'variant-locked' }] }, {}] });
      const wrong: string[] = [];
      for (const name of names) {
        const answer = await judge([name]).catch((error: Error) => error.message.split('\n')[0]!);
        if (answer !== plain) wrong.push(`${name}: ${answer.startsWith('{') ? 'another answer' : answer}`);
        if (answer.startsWith('no answer')) break;
      }
      expect(wrong).toEqual([]);
      expect(await judge(names)).toBe(await judge(names.map((_, i) => `harmless${i}`)));
    }, 120_000);
  });

  describe('what it keeps', () => {
    it('listens for scrolling only from when it is asked something until it is stopped', async () => {
      page = await browser.newPage();
      await page.addInitScript(() => {
        const listening: [EventTarget, string, unknown, boolean][] = [];
        const { addEventListener: add, removeEventListener: remove } = EventTarget.prototype;
        const capture = (options: unknown) => (typeof options === 'object' && options ? !!(options as AddEventListenerOptions).capture : !!options);
        const same = (target: EventTarget, type: string, fn: unknown, options: unknown) =>
          listening.findIndex((l) => l[0] === target && l[1] === type && l[2] === fn && l[3] === capture(options));
        EventTarget.prototype.addEventListener = function (type: string, fn: never, options: never) {
          const target = this ?? window;
          if (same(target, type, fn, options) < 0) listening.push([target, type, fn, capture(options)]);
          return add.call(target, type, fn, options);
        };
        EventTarget.prototype.removeEventListener = function (type: string, fn: never, options: never) {
          const target = this ?? window;
          const i = same(target, type, fn, options);
          if (i >= 0) listening.splice(i, 1);
          return remove.call(target, type, fn, options);
        };
        Object.assign(window, { scrolling: () => listening.filter(([, type]) => type.startsWith('scroll')).map(([, type]) => type).sort() });
      });
      const html = `<!doctype html><html><head><style>:root { ${LIGHT} } html.dark { ${DARK} } main { container-type: inline-size } #t { background: #fff }</style></head><body><main><p id="t"></p></main></body></html>`;
      await page.route('http://xray.test/', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: html }));
      await page.goto('http://xray.test/');
      await page.addScriptTag({ path: 'dist/client.js' });
      await page.evaluate(() => void window.__xrayClient.start({ hotkeys: [] }));
      const seen = await page.evaluate(async () => {
        const { scrolling } = window as never as { scrolling(): string[] };
        const xray = window.__xray!;
        const wait = () => new Promise((resolve) => setTimeout(resolve, 150));
        const el = document.querySelector('#t')!;
        const out: Record<string, string[]> = {};
        const note = async (name: string, run: () => unknown) => {
          await run();
          out[name] = scrolling();
          await wait();
          expectSame(name);
        };
        const expectSame = (name: string) => {
          if (`${out[name]}` !== `${scrolling()}`) out[`${name}, later`] = scrolling();
        };
        await note('loaded', () => {});
        await note('stopped, never started', () => xray.stop());
        await note('inspected', () => xray.inspect(el));
        await note('inspected, stopped', () => xray.stop());
        await note('inspected again', () => xray.inspect(el));
        await note('inspected, invalidated', () => xray.invalidate());
        await note('recorded', () => xray.record());
        await note('recorded, stopped', () => xray.stop());
        await note('recorded in slices', () => xray.recordAsync());
        await note('recorded in slices, invalidated', () => xray.invalidate());
        xray.start();
        await wait();
        const running = scrolling();
        await note('started, stopped', () => xray.stop());
        await note('started and stopped at once', () => (xray.start(), xray.stop()));
        return { ...out, running };
      });
      const ours = ['scroll', 'scrollend'];
      expect(seen).toEqual({
        loaded: [],
        'stopped, never started': [],
        inspected: ours,
        'inspected, stopped': [],
        'inspected again': ours,
        'inspected, invalidated': [],
        recorded: ours,
        'recorded, stopped': [],
        'recorded in slices': ours,
        'recorded in slices, invalidated': [],
        // The overlay's own, for where it draws the outline and for what a phone shows of the
        // page, and the engine's two.
        running: ['scroll', 'scroll', ...ours],
        'started, stopped': [],
        'started and stopped at once': [],
      });
    }, 30_000);

    it('does not copy a large attribute for everything inside it', async () => {
      const rows = '<div class="row"><p>a</p><p>b</p></div>'.repeat(150);
      const css = `:root { ${LIGHT} } .dark { ${DARK} } .row { background: #fff } .dark .row { background: #18181b } p { color: #111 }`;
      const measure = async (size: number) => {
        await open(css, `<div id="root" data-page="${'x'.repeat(size)}">${rows}</div>`);
        const result = await page.evaluate(() => {
          const { memory } = performance as never as { memory: { usedJSHeapSize: number } };
          window.gc();
          const before = memory.usedJSHeapSize;
          const times = Array.from({ length: 3 }, () => {
            window.__xray!.refresh();
            const from = performance.now();
            window.__xray!.record({ perSource: Infinity });
            return performance.now() - from;
          });
          window.gc();
          return { ms: Math.min(...times), kept: memory.usedJSHeapSize - before };
        });
        await page.close();
        return result;
      };
      const [small, large] = [await measure(10), await measure(500_000)];
      expect(large.kept - small.kept).toBeLessThan(2_000_000);
      // Twice, and an allowance for a machine doing something else.
      expect(large.ms).toBeLessThan(small.ms * 2 + 50);
    }, 60_000);

    it('lets go of shadow roots when stopped, and finds those that are left again', async () => {
      await open(`:root { ${LIGHT} } @media (prefers-color-scheme: dark) { :root { ${DARK} } }`, '<p id="t"></p>');
      const result = await page.evaluate(async () => {
        const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
        const add = () => {
          const host = document.createElement('div');
          host.attachShadow({ mode: 'open' }).innerHTML = '<style>b { background: #fff }</style><b>x</b>';
          document.body.append(host);
          return host;
        };
        const kept = add();
        const xray = window.__xray!;
        const removed = await (async () => {
          const host = add();
          xray.start();
          xray.record();
          await wait(400);
          const ref = new WeakRef(host.shadowRoot!);
          host.remove();
          return ref;
        })();
        xray.stop();
        const roots = xray.diagnose().shadowRoots;
        for (let i = 0; i < 5 && removed.deref(); i++) {
          await wait(50);
          window.gc();
        }
        xray.start();
        const kind = xray.inspect(kept.shadowRoot!.querySelector('b')!).findings[0]!.kind;
        const again = xray.diagnose().shadowRoots;
        xray.stop();
        return { collected: !removed.deref(), roots, kind, again };
      });
      expect(result).toEqual({ collected: true, roots: 0, kind: 'variant-locked', again: 1 });
    }, 30_000);
  });
});
