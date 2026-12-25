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

    it('and says what it could not check because of it, until there is nothing to lose', async () => {
      const css = `:root { ${LIGHT} } html.dark { ${DARK} } main { container-type: inline-size } .row { height: 60px } p { background: #fff }`;
      await open(css, `<main>${ROWS}<p id="t"></p></main>`);
      const inspect = () =>
        page.evaluate(() => {
          const { findings, warnings } = window.__xray!.inspect(document.querySelector('#t')!);
          return [findings[0]!.kind, warnings.some((w) => w.includes('lose your scroll position'))];
        });
      await page.evaluate(() => window.scrollTo(0, 900));
      expect(await inspect()).toEqual(['literal', true]);
      expect(await page.evaluate(() => window.scrollY)).toBe(900);
      await page.evaluate(() => window.scrollTo(0, 0));
      expect(await inspect()).toEqual(['variant-locked', false]);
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
      expect(black!.kind).not.toBe('variant-locked');
      const [whiteInDark, blackInDark] = await judge(true);
      expect(blackInDark).toMatchObject({ kind: 'variant-locked', severity: 'high', variants: { active: 'dark', wrongIn: ['base'] } });
      expect(whiteInDark!.kind).not.toBe('variant-locked');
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
        // Read in `collectedFor`, before the engine is asked anything. Take this out once that is
        // safe too.
        all.delete('getRootNode');
        return [...all];
      });
      expect(names.length).toBeGreaterThan(250);
      expect(names).toEqual(expect.arrayContaining(['parentElement', 'attributes', 'style', 'appendChild', 'scrollTop']));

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
