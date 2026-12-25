/**
 * The colour scheme axis: pages that theme with the operating system setting.
 *
 * Nothing on such a page can be toggled, so xray edits the parsed stylesheets for as long
 * as it takes to read a value. Two things have to hold for that to be acceptable. What the
 * browser then computes must be what it would compute under the other setting, which is
 * checked by asking a second page that really is under it. And the page must be exactly as
 * it was afterwards, which is checked by comparing every rule, condition and attribute.
 */
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ElementReport } from '../src/client/analyse';
import type { RecordDeps } from '../src/client/record';
import type { TokenResolver } from '../src/client/tokens';
import { bundleRecord, findChromium, openPage } from './browser';

const chromium = await findChromium();

type Scheme = 'light' | 'dark';
const SCHEMES: Scheme[] = ['light', 'dark'];
const other = (scheme: Scheme): Scheme => (scheme === 'light' ? 'dark' : 'light');

const RGB = { light: 'rgb(255, 255, 255)', dark: 'rgb(11, 14, 20)' };
const LIGHT = '--surface: #ffffff; --text: #111111;';
const DARK = '--surface: #0b0e14; --text: #e6e9ef;';

const MEDIA = `:root { ${LIGHT} --brand-background: #3355ff } @media (prefers-color-scheme: dark) { :root { ${DARK} } }`;
const DARK_FIRST = `:root { ${DARK} --brand-background: #3355ff } @media (prefers-color-scheme: light) { :root { ${LIGHT} } }`;
/** A page written for the scheme it is shown in, which is the one its values can be locked to. */
const written: Record<Scheme, string> = { light: MEDIA, dark: DARK_FIRST };
const LIGHT_DARK = `:root { color-scheme: light dark; --surface: light-dark(#ffffff, #0b0e14); --text: light-dark(#111111, #e6e9ef); --brand-background: #3355ff }`;
const DENSITY = `
  .compact { --space-100: 4px; --space-200: 8px; --radius-100: 2px }
  .cosy { --space-100: 8px; --space-200: 16px; --radius-100: 4px }`;
const MIXED = `
  :root { color-scheme: light dark; --surface: #ffffff; --text: light-dark(#111111, #e6e9ef); --brand-background: #3355ff }
  @media (prefers-color-scheme: dark) { :root { --surface: #0b0e14 } } ${DENSITY}`;

/** What the body of every page holds: hardcoded for one scheme, tokenised, and constant. */
const PARTS = `
  body { background: var(--surface); color: var(--text) }
  .light { background-color: #ffffff } .dark-one { background-color: #0b0e14 }
  .good { background-color: var(--surface) } .brand { background-color: #3355ff }`;
const BODY = `<div class="light"></div><div class="dark-one"></div><div class="good"></div><div class="brand"></div>`;
const hardcoded: Record<Scheme, string> = { light: '.light', dark: '.dark-one' };

const html = (css: string, { body = BODY, head = '', attrs = '' } = {}) =>
  `<!doctype html><html ${attrs}><head>${head}<style>${css}</style><style>${PARTS}</style></head><body>${body}</body></html>`;

/** Every rule, condition and attribute on the page, except in what xray itself put there. */
const HELPERS = `
  window.roots = () => {
    const out = [document];
    for (const root of out) for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot && !el.hasAttribute('data-xray')) out.push(el.shadowRoot);
    }
    return out;
  };
  window.hostState = () => {
    const lines = [];
    const rules = (list) => { for (const rule of list) {
      lines.push(rule.cssText, rule.media ? rule.media.mediaText : '');
      if (rule.styleSheet) sheet(rule.styleSheet);
      if (rule.cssRules) rules(rule.cssRules);
    } };
    const sheet = (s) => {
      lines.push('sheet ' + s.href + ' ' + s.media.mediaText + ' ' + s.disabled);
      let list = null;
      try { list = s.cssRules } catch { lines.push('unreadable') }
      if (list) rules(list);
    };
    for (const root of roots()) {
      for (const s of [...root.styleSheets, ...root.adoptedStyleSheets]) sheet(s);
      for (const el of root.querySelectorAll('*')) {
        if (el.hasAttribute('data-xray')) continue;
        lines.push('<' + el.localName + [...el.attributes].map((a) => ' ' + a.name + '="' + a.value + '"').join(''));
      }
    }
    return lines.join('\\n');
  };
  window.deps = () => {
    __xray.refresh();
    return {
      resolver: __xray.resolver, collectedFor: (el) => __xray.collectedFor(el),
      analyseOptions: { lengthTolerance: 1, colorTolerance: 0.02 },
    };
  };
  window.flip = (to) => {
    __xray.diagnose(); // makes a resolver if nothing has yet
    const { resolver } = __xray;
    const axis = resolver.axes.find((a) => a.name === 'scheme');
    return resolver.flip(document.body, axis, axis.variants.find((v) => v.label === to));
  };
  window.surface = (selector = 'body') => getComputedStyle(document.querySelector(selector)).backgroundColor;`;

declare global {
  interface Window {
    hostState(): string;
    deps(): RecordDeps;
    flip(to: Scheme): boolean;
    surface(selector?: string): string;
  }
}

describe.skipIf(!chromium)('the colour scheme axis, in a real browser', () => {
  let browser: Browser;
  let record: string;
  let pages: Page[] = [];

  beforeAll(async () => {
    browser = await chromium!.launch({ headless: true });
    record = await bundleRecord();
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });
  afterEach(async () => {
    await Promise.all(pages.map((page) => page.close()));
    pages = [];
  });

  async function open(source: string, colorScheme: Scheme, files: Record<string, string> = {}): Promise<Page> {
    const page = await openPage(browser, source, [record, HELPERS], { colorScheme, files });
    pages.push(page);
    return page;
  }

  const axesOf = (page: Page) => page.evaluate(() => window.__xray!.diagnose().axes.map((a) => `${a.name}: ${a.variants}`));
  const inspect = (page: Page, selector: string): Promise<ElementReport> =>
    page.evaluate((s) => window.__xray!.inspect(document.querySelector(s)!), selector);
  const background = async (page: Page, selector: string) =>
    (await inspect(page, selector)).findings.find((f) => f.prop === 'background-color')!;
  const schemeWarning = ({ warnings }: { warnings: string[] }) => warnings.filter((w) => w.includes('colour scheme')).join();

  /** The finding for a light value on a page that is light unless told otherwise, seen in `scheme`. */
  const locked = (scheme: Scheme) => ({
    kind: 'variant-locked',
    severity: 'high',
    tokens: ['--surface'],
    variants: {
      axis: 'scheme',
      active: scheme,
      wrongIn: ['dark'],
      values: [
        { label: 'light', value: RGB.light, active: scheme === 'light', wrong: false },
        { label: 'dark', value: RGB.dark, active: scheme === 'dark', wrong: true },
      ],
    },
  });
  /** What is said of a value that is a token only where the page is told to be otherwise. */
  const themed = (scheme: Scheme) => ({
    kind: 'literal',
    severity: 'low',
    variants: null,
    message: `${RGB[scheme]} is --surface at ${scheme}, not at ${other(scheme)}. If it should follow the theme, use the token.`,
  });

  describe.each(SCHEMES)('with the system in %s', (scheme) => {
    it.each([
      ['a media query', MEDIA, []],
      ['light-dark()', LIGHT_DARK, []],
      ['both, beside a density class', MIXED, ['cosy|compact: compact,cosy']],
    ])('finds the axis and the values locked to it: %s', async (_, css, others) => {
      const page = await open(html(css, { attrs: 'class="compact"' }), scheme);
      const axes = await axesOf(page);
      expect(axes).toContain('scheme: light,dark');
      expect(axes).toHaveLength(1 + others.length);

      const finding = await background(page, '.light');
      expect(finding).toMatchObject(locked(scheme));
      expect(finding.message).toBe(
        scheme === 'light'
          ? 'rgb(255, 255, 255) is --surface at light only. That token changes with scheme: hardcoding it breaks dark.'
          : 'rgb(255, 255, 255) is --surface at light. This is dark, where --surface is rgb(11, 14, 20): the hardcoded value is wrong here.',
      );
      expect(await background(page, '.dark-one')).toMatchObject(themed('dark'));
      expect(await background(page, '.good')).toMatchObject({ kind: 'tokenized', severity: 'ok' });
      expect(await background(page, '.brand')).toMatchObject({ kind: 'literal', tokens: ['--brand-background'], variants: null });
      const recorded = await page.evaluate(() => window.__xray!.record());
      expect(recorded.axes.find((a) => a.name === 'scheme')).toEqual({ name: 'scheme', variants: ['light', 'dark'], active: scheme });
      expect(recorded.warnings).toEqual([]);
    });

    it('still reports the density axis beside it', async () => {
      const page = await open(html(`${MIXED} .t { padding: 4px }`, { attrs: 'class="compact"', body: '<p class="t"></p>' }), scheme);
      expect((await inspect(page, '.t')).findings[0]).toMatchObject({ kind: 'variant-locked', variants: { wrongIn: ['cosy'] } });
    });

    // Each way of asking for the scheme, against a page that really is in the other one.
    const adopt = `<script>
      const sheet = new CSSStyleSheet();
      sheet.replaceSync('@media (prefers-color-scheme: dark) { :root { ${DARK} } }');
      document.adoptedStyleSheets = [sheet];
    </script>`;
    it.each<[string, string, Record<string, string>?]>([
      ['light by default', html(`:root { ${DARK} } @media (prefers-color-scheme: light) { :root { ${LIGHT} } }`)],
      ['a negated query', html(`:root { ${LIGHT} } @media not all and (prefers-color-scheme: light) { :root { ${DARK} } }`)],
      ['a query list', html(`:root { ${LIGHT} } @media print, (prefers-color-scheme: dark) and (min-width: 10px) { :root { ${DARK} } }`)],
      ['<style media>', html(`:root { ${LIGHT} }`, { body: `<style media="(prefers-color-scheme:DARK)">:root { ${DARK} }</style>${BODY}` })],
      [
        '<link media>',
        html(`:root { ${LIGHT} }`, { body: `<link rel="stylesheet" href="dark.css" media="(prefers-color-scheme: dark)">${BODY}` }),
        { 'http://xray.test/dark.css': `:root { ${DARK} }` },
      ],
      [
        '@import with a condition',
        html(`@import url(light.css); @import url(dark.css) (prefers-color-scheme: dark);`),
        { 'http://xray.test/light.css': `:root { ${LIGHT} }`, 'http://xray.test/dark.css': `:root { ${DARK} }` },
      ],
      ['@layer and @supports', html(`@layer a, b; @layer a { :root { ${LIGHT} } } @layer b { @supports (color: red) { @media (prefers-color-scheme: dark) { :root { ${DARK} } } } }`)],
      ['one condition in another', html(`:root { ${LIGHT} } @media (min-width: 10px) { @media (prefers-color-scheme: dark) { :root { ${DARK} } } }`)],
      ['a query nested in a rule', html(`:root { ${LIGHT} @media (prefers-color-scheme: dark) { ${DARK} } }`)],
      ['an adopted stylesheet', html(`:root { ${LIGHT} }`, { body: BODY + adopt })],
      ['tokens built from others', html(`${MEDIA.replaceAll('--surface', '--base')} :root { --surface: var(--base) }`)],
      ['light-dark() with color-scheme set by the query', html(`${LIGHT_DARK.replace('light dark', 'light')} @media (prefers-color-scheme: dark) { :root { color-scheme: dark } }`)],
      ['light-dark() allowed by a <meta>', html(LIGHT_DARK.replace('color-scheme: light dark;', ''), { head: '<meta name="color-scheme" content="light dark">' })],
      ['light-dark() allowed by a style attribute', html(LIGHT_DARK.replace('color-scheme: light dark;', ''), { attrs: 'style="top: 1px;  color-scheme:light dark"' })],
      ['light-dark() in a typed property', html(`@property --surface { syntax: "<color>"; inherits: true; initial-value: red } ${LIGHT_DARK}`)],
      ['light-dark() with the declaration marked important', html(LIGHT_DARK.replace('light dark;', 'dark light !important;'))],
    ])('agrees with a page that is in the other scheme: %s', async (name, source, files) => {
      const base = name === 'light by default' ? 'dark' : 'light';
      const page = await open(source, scheme, files);
      const real = await open(source, other(scheme), files);
      expect(await axesOf(page)).toEqual(['scheme: light,dark']);
      const before = await page.evaluate(() => window.hostState());

      const finding = await background(page, hardcoded[base]);
      expect(finding).toMatchObject({ kind: 'variant-locked', severity: 'high', tokens: expect.arrayContaining(['--surface']), variants: { active: scheme } });
      expect((await background(page, hardcoded[other(base)])).kind).toBe('literal');
      expect(finding.variants!.values.find((v) => !v.active)!.value).toBe(await real.evaluate(() => window.surface()));
      expect(await page.evaluate(() => window.hostState())).toBe(before);

      const flipped = await page.evaluate((to) => [window.flip(to), window.surface()], other(scheme));
      expect(flipped).toEqual([true, RGB[other(scheme)]]);
      // The rules that apply have changed, and what is wrong with the page has not.
      expect(await background(page, hardcoded[base])).toMatchObject({ kind: 'variant-locked', variants: { active: other(scheme), wrongIn: [other(base)] } });
      expect((await background(page, hardcoded[other(base)])).kind).toBe('literal');
      expect(await axesOf(page)).toEqual(['scheme: light,dark']);
      await page.evaluate(() => window.__xray!.refresh());
      expect(await axesOf(page)).toEqual(['scheme: light,dark']);
      expect(await background(page, hardcoded[base])).toMatchObject({ kind: 'variant-locked' });
      expect((await background(page, hardcoded[other(base)])).kind).toBe('literal');

      expect(await page.evaluate((to) => [window.flip(to), window.surface()], scheme)).toEqual([true, RGB[scheme]]);
      expect(await page.evaluate(() => window.hostState())).toBe(before);
    });

    it('leaves the rest of a condition to hold or not', async () => {
      const page = await open(html(`:root { ${LIGHT} } @media (prefers-color-scheme: dark) and (min-width: 5000px) { :root { ${DARK} } }`), scheme);
      expect(await axesOf(page)).toEqual([]);
      expect(await background(page, '.light')).toMatchObject({ kind: 'literal' });
    });

    it('gives a page whose class mirrors the setting one axis, not two', async () => {
      const page = await open(
        html(
          `:root { ${LIGHT} --edge: #dddddd } html.dark { ${DARK} --edge: #333333 }
           @media (prefers-color-scheme: dark) { :root:not(.light) { ${DARK} --edge: #333333 } } :root { color-scheme: light dark }`,
          { attrs: `class="${scheme}"` },
        ),
        scheme,
      );
      const { axes, warnings } = await page.evaluate(() => window.__xray!.record());
      expect(axes.map((a) => a.name)).not.toContain('scheme');
      expect(axes).toHaveLength(1);
      expect(warnings).toEqual([]);
    });

    it('knows a theme by its values when its name does not say light or dark', async () => {
      const css = `:root { ${LIGHT} --edge: #ddd } .midnight { ${DARK} --edge: #333 } @media (prefers-color-scheme: dark) { :root { ${DARK} --edge: #333 } }`;
      const page = await open(html(css, { attrs: scheme === 'dark' ? 'class="midnight"' : '' }), scheme);
      expect(await axesOf(page)).toEqual(['midnight: base,midnight']);
    });

    it('does not mistake a way out of the setting for a theme', async () => {
      const page = await open(html(`:root { ${LIGHT} --edge: #ddd } @media (prefers-color-scheme: dark) { :root:not(.light) { ${DARK} --edge: #333 } }`), scheme);
      expect(await axesOf(page)).toEqual(['scheme: light,dark']);
    });

    it('claims nothing where a class decides color-scheme', async () => {
      const css = `${LIGHT_DARK} html.pinned { color-scheme: ${scheme} }`;
      const page = await open(html(css, { attrs: 'class="pinned"' }), scheme);
      expect(await axesOf(page)).toEqual([]);
      expect((await background(page, hardcoded[scheme])).kind).toBe('literal');
    });

    it('is quiet about a value the page hardcodes for each scheme', async () => {
      const css = `${MEDIA} .t { background: #ffffff } @media (prefers-color-scheme: dark) { .t { background: #0b0e14 } }`;
      const page = await open(html(css, { body: '<p class="t"></p>' }), scheme);
      expect(await background(page, '.t')).toMatchObject({ kind: 'literal', tokens: ['--surface'] });
    });

    it('does not let one element answer for another that differs only in the other scheme', async () => {
      const css = `${written[scheme]} .t { background: ${scheme === 'light' ? '#ffffff' : '#0b0e14'} }
        ${scheme === 'light' ? '@media (prefers-color-scheme: dark) { .in { --surface: #ff0000 } }' : '@media (prefers-color-scheme: light) { .in { --surface: #ff0000 } }'}`;
      const page = await open(html(css, { body: '<p class="t" id="a"></p><div class="in"><p class="t" id="b"></p></div>' }), scheme);
      const there = async (id: string) => (await background(page, id)).variants!.values.find((v) => !v.active)!.value;
      expect(await there('#a')).toBe(RGB[other(scheme)]);
      expect(await there('#b')).toBe('rgb(255, 0, 0)');
    });

    it('reaches into shadow roots, and out of them', async () => {
      const css = scheme === 'light' ? '#ffffff' : '#0b0e14';
      const component = `<x-card><template shadowrootmode="open"><style>
          @media (prefers-color-scheme: ${other(scheme)}) { :host { --surface: #00ff00 } }
          .inner { background-color: ${css} }</style><div class="inner"></div><slot></slot></template><p class="t"></p></x-card>`;
      const page = await open(html(`${written[scheme]} .t { background-color: ${css} }`, { body: component }), scheme);
      const before = await page.evaluate(() => window.hostState());
      const inner = await page.evaluate(() => {
        const el = document.querySelector('x-card')!.shadowRoot!.querySelector('.inner')!;
        return window.__xray!.inspect(el).findings.find((f) => f.prop === 'background-color')!;
      });
      // The component's own rule for the other scheme wins there, for both of these.
      for (const finding of [inner, await background(page, '.t')]) {
        expect(finding).toMatchObject({ kind: 'variant-locked', variants: { axis: 'scheme', wrongIn: [other(scheme)] } });
        expect(finding.variants!.values.find((v) => !v.active)!.value).toBe('rgb(0, 255, 0)');
      }
      const flipped = await page.evaluate((to) => {
        window.flip(to);
        return getComputedStyle(document.querySelector('x-card')!).getPropertyValue('--surface');
      }, other(scheme));
      expect(flipped).toBe('#00ff00');
      await page.evaluate((to) => window.flip(to), scheme);
      expect(await page.evaluate(() => window.hostState())).toBe(before);
    });

    it('says so when only a component themes that way', async () => {
      const component = `<x-card><template shadowrootmode="open"><style>
          :host { ${LIGHT} } @media (prefers-color-scheme: dark) { :host { ${DARK} } }
          .inner { background-color: #ffffff }</style><div class="inner"></div></template></x-card><p class="light"></p>`;
      const page = await open(html('', { body: component }), scheme);
      expect(await axesOf(page)).toEqual([]);
      const recording = await page.evaluate(() => window.__xray!.record());
      expect(schemeWarning(recording)).toContain('the shadow root of <x-card>');
      expect(recording.findings.map((f) => f.kind)).not.toContain('variant-locked');
      expect(schemeWarning(await inspect(page, '.light'))).toBe('');
    });

    it('never claims an axis from a stylesheet it cannot read, and names it', async () => {
      const page = await open(
        html(`:root { ${LIGHT} }`, {
          body: `<link rel="stylesheet" href="http://cdn.test/dark.css" media="(prefers-color-scheme: dark)">
                 <style>@import url(http://cdn.test/more.css) (prefers-color-scheme: dark);</style>${BODY}`,
        }),
        scheme,
        { 'http://cdn.test/dark.css': `:root { ${DARK} }`, 'http://cdn.test/more.css': `:root { --edge: red }` },
      );
      expect(await axesOf(page)).toEqual([]);
      const report = await inspect(page, hardcoded[scheme]);
      expect(report.findings.map((f) => f.kind)).not.toContain('variant-locked');
      expect(schemeWarning(report)).toContain('http://cdn.test/dark.css');
      expect(schemeWarning(report)).toContain('http://cdn.test/more.css');
      const unmodelled = await page.evaluate(() => (window.__xray as never as { resolver: TokenResolver }).resolver.unmodelledScheme);
      expect(unmodelled.map((u) => u.sheet)).toEqual(['http://cdn.test/dark.css', 'http://cdn.test/more.css']);
      expect(schemeWarning(await page.evaluate(() => window.__xray!.record()))).toContain('another origin');
    });

    it('cannot know about a query inside one, and claims nothing', async () => {
      const page = await open(
        html('', { body: `<link rel="stylesheet" href="http://cdn.test/theme.css">${BODY}` }),
        scheme,
        { 'http://cdn.test/theme.css': MEDIA },
      );
      expect(await axesOf(page)).toEqual([]);
      const report = await inspect(page, hardcoded[scheme]);
      expect(report.findings[0]).toMatchObject({ kind: 'literal', tokens: ['--surface'] });
      expect(report.warnings.join()).toContain('could not be read (cross-origin)');
    });

    it('claims nothing if the browser will not change a condition, and says so', async () => {
      const page = await open(html(MEDIA), scheme);
      const before = await page.evaluate(() => window.hostState());
      await page.evaluate(() => {
        const { get } = Object.getOwnPropertyDescriptor(MediaList.prototype, 'mediaText')!;
        Object.defineProperty(MediaList.prototype, 'mediaText', { get, set() {}, configurable: true });
      });
      const report = await inspect(page, hardcoded[scheme]);
      expect(report.findings[0]).toMatchObject({ kind: 'literal' });
      expect(schemeWarning(report)).toContain('the browser would not let');
      expect(await page.evaluate((to) => window.flip(to), other(scheme))).toBe(false);
      expect(await page.evaluate(() => window.hostState())).toBe(before);
    });
  });

  /** Everything xray edits, on one page, with something for a sloppy restore to get wrong. */
  const EVERYTHING = html(
    `${MIXED} html { color-scheme: light dark !important; margin: 0 } .q { color-scheme: only light dark; top: 0 }
     @layer z { @media screen and (prefers-color-scheme: dark), print { .light { --surface: #123456; opacity: 0.5 } } }
     @media (prefers-color-scheme) { :root { --a: 1 } } @media (prefers-color-scheme: dark) and (nonsense: 3) { :root { --b: 1 } }`,
    {
      attrs: 'class="b  compact a" style="margin:0;;  --odd:1" data-x',
      head: '<meta name="color-scheme" content="dark light">',
      body: `${BODY.repeat(6)}<p class="q light" style="color-scheme:light dark"></p>
        <style media="(PREFERS-COLOR-SCHEME:dark)  and (min-width:1px)">:root { --c: 1 }</style>
        <x-card><template shadowrootmode="open"><style>@media (prefers-color-scheme: light) { :host { --d: 1 } } i { padding: 4px }</style><i></i></template></x-card>`,
    },
  );

  describe('host safety', () => {
    it.each(SCHEMES)('leaves every rule, condition and attribute as it was: %s', async (scheme) => {
      const page = await open(EVERYTHING, scheme);
      const result = await page.evaluate(async (to) => {
        const before = window.hostState();
        const same: Record<string, boolean> = {};
        let edits = 0;
        const { set, get } = Object.getOwnPropertyDescriptor(MediaList.prototype, 'mediaText')!;
        Object.defineProperty(MediaList.prototype, 'mediaText', {
          get,
          set(value) {
            edits++;
            set!.call(this, value);
          },
        });
        for (const el of document.querySelectorAll('body *')) window.__xray!.inspect(el);
        same.inspect = window.hostState() === before;
        window.__xray!.refresh();
        window.__xray!.record({ perSource: Infinity });
        same.sweep = window.hostState() === before;

        const seen: boolean[] = [];
        for (const stopAt of [0, 1, 3, 10]) {
          const controller = new AbortController();
          await window.__xrayRecord
            .recordPageAsync(window.deps(), {
              signal: controller.signal,
              sliceMs: 0,
              perSource: Infinity,
              onProgress: (done) => {
                seen.push(window.hostState() === before);
                if (done >= stopAt) controller.abort();
              },
            })
            .catch(() => {});
          seen.push(window.hostState() === before);
        }
        same.aborted = seen.every(Boolean);
        const probed = edits;
        window.flip(to);
        same.flipShows = window.hostState() !== before;
        const flipped = window.hostState();
        window.__xray!.record({ perSource: Infinity });
        same.sweepWhileFlipped = window.hostState() === flipped;
        window.flip(to === 'dark' ? 'light' : 'dark');
        same.flipBack = window.hostState() === before;
        return { same, probed };
      }, other(scheme));
      expect(result.same).toEqual({ inspect: true, sweep: true, aborted: true, flipShows: true, sweepWhileFlipped: true, flipBack: true });
      expect(result.probed).toBeGreaterThan(0);
    }, 30_000);

    it.each(SCHEMES)('puts everything back when something throws half way: %s', async (scheme) => {
      const page = await open(EVERYTHING, scheme);
      const result = await page.evaluate((to) => {
        const attempts: { threw: boolean; reached: boolean; same: boolean }[] = [];
        const attempt = (before: string) => {
          window.__xray!.refresh();
          const real = window.getComputedStyle;
          let reached = false;
          window.getComputedStyle = (...args) => {
            if (window.hostState() !== before) {
              reached = true;
              throw new Error('half way');
            }
            return real(...args);
          };
          let threw = false;
          try {
            window.__xray!.inspect(document.querySelector('.light, .dark-one')!);
            window.__xray!.inspect(document.querySelector('.dark-one')!);
          } catch {
            threw = true;
          } finally {
            window.getComputedStyle = real;
          }
          attempts.push({ threw, reached, same: window.hostState() === before });
        };
        const start = window.hostState();
        attempt(start);
        // The same from inside a flip, where what it has to go back to is the flip.
        window.flip(to);
        attempt(window.hostState());
        window.flip(to === 'dark' ? 'light' : 'dark');
        return { attempts, same: window.hostState() === start };
      }, other(scheme));
      const good = { threw: true, reached: true, same: true };
      expect(result).toEqual({ attempts: [good, good], same: true });
    });

    it('never paints the other scheme on a page with transitions, and changes no attribute', async () => {
      const page = await open(html(`${MEDIA} body, .light { transition: background-color 1s, color 1s }`), 'light');
      const result = await page.evaluate(async () => {
        // One does begin and is cancelled in the same task, as when a class is swapped.
        let ended = 0;
        document.addEventListener('transitionend', () => ended++);
        const observer = new MutationObserver(() => {});
        observer.observe(document, { attributes: true, subtree: true });
        const finding = window.__xray!.inspect(document.querySelector('.light')!).findings[0]!;
        const colours: string[] = [];
        for (let i = 0; i < 5; i++) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          colours.push(window.surface());
        }
        return { ended, animations: document.getAnimations().length, colours: [...new Set(colours)], records: observer.takeRecords().length, kind: finding.kind };
      });
      expect(result).toEqual({ ended: 0, animations: 0, colours: [RGB.light], records: 0, kind: 'variant-locked' });
    });

    it('survives the page changing its stylesheets during a sweep', async () => {
      const page = await open(EVERYTHING, 'light');
      const result = await page.evaluate(async () => {
        const sheet = document.styleSheets[0]!;
        let step = 0;
        let expected = '';
        const drift: number[] = [];
        const recording = await window.__xrayRecord.recordPageAsync(window.deps(), {
          sliceMs: 0,
          perSource: Infinity,
          onProgress: () => {
            if (expected && window.hostState() !== expected) drift.push(step);
            step++;
            if (step === 2) sheet.insertRule('@media (prefers-color-scheme: dark) { .new { --surface: red } }', 0);
            if (step === 4) sheet.deleteRule(sheet.cssRules.length - 1);
            if (step === 6) for (const rule of sheet.cssRules) if (rule instanceof CSSMediaRule) rule.media.mediaText = 'print';
            if (step === 8) document.querySelector('style')!.textContent = ':root { --surface: #fff }';
            if (step === 10) document.querySelector('style')!.remove();
            expected = window.hostState();
          },
        });
        return { drift, step, failures: recording.warnings.filter((w) => w.startsWith('Failed')) };
      });
      expect(result.step).toBeGreaterThan(10);
      expect(result).toMatchObject({ drift: [], failures: [] });
    }, 30_000);

    it('does not undo what the page changed during a flip', async () => {
      const page = await open(html(MEDIA, { attrs: 'style="color-scheme: light dark"' }), 'light');
      const result = await page.evaluate(() => {
        window.flip('dark');
        const media = (document.styleSheets[0]!.cssRules[1] as CSSMediaRule).media;
        media.mediaText = 'print';
        document.documentElement.style.setProperty('top', '3px');
        window.flip('light');
        return [media.mediaText, document.documentElement.getAttribute('style')];
      });
      expect(result).toEqual(['print', 'color-scheme: light dark; top: 3px;']);
    });
  });

  describe('when the system setting changes', () => {
    it.each([true, false])('follows it (overlay open: %s)', async (active) => {
      const page = await open(html(MEDIA), 'light');
      if (active) await page.evaluate(() => window.__xray!.start());
      expect(await background(page, '.light')).toMatchObject({ kind: 'variant-locked', variants: { active: 'light' } });
      await page.emulateMedia({ colorScheme: 'dark' });
      if (active) await page.waitForTimeout(120);
      expect(await background(page, '.light')).toMatchObject(locked('dark'));
      expect(await background(page, '.dark-one')).toMatchObject(themed('dark'));
    });

    it('lets go of a flip, exactly', async () => {
      const page = await open(EVERYTHING, 'light');
      const before = await page.evaluate(() => {
        const before = window.hostState();
        window.flip('dark');
        return before;
      });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForTimeout(50);
      expect(await page.evaluate(() => [window.hostState(), window.surface()])).toEqual([before, RGB.dark]);
      expect(await background(page, '.light')).toMatchObject({ kind: 'variant-locked', variants: { active: 'dark' } });
      expect((await background(page, '.dark-one')).kind).toBe('literal');
    });
  });

  it('brings a stylesheet that arrives during a flip into it, and back out', async () => {
    const page = await open(html(MEDIA), 'light');
    const result = await page.evaluate(() => {
      window.flip('dark');
      const style = document.createElement('style');
      style.textContent = '@media (prefers-color-scheme: dark) { :root { --surface: #010203 } }';
      document.head.append(style);
      window.__xray!.refresh();
      const during = window.surface();
      window.flip('light');
      return [during, window.surface(), (style.sheet!.cssRules[0] as CSSMediaRule).media.mediaText];
    });
    expect(result).toEqual(['rgb(1, 2, 3)', RGB.light, '(prefers-color-scheme: dark)']);
  });

  it('flips from the panel, and back', async () => {
    const page = await open(html(MEDIA), 'light');
    const before = await page.evaluate(() => window.hostState());
    await page.evaluate(() => {
      window.__xray!.start();
      (window.__xray as never as { pin(el: Element): void }).pin(document.querySelector('.light')!);
    });
    await page.getByRole('button', { name: 'dark', exact: true }).click();
    expect(await page.evaluate(() => window.surface())).toBe(RGB.dark);
    await page.getByRole('button', { name: 'light', exact: true }).click();
    expect(await page.evaluate(() => window.surface())).toBe(RGB.light);
    expect(await page.evaluate(() => window.hostState())).toBe(before);
  });

  it.each(['stop', 'Escape'])('puts the page back when xray is closed during a flip: %s', async (how) => {
    const page = await open(EVERYTHING, 'light');
    const colours = () => page.evaluate(() => [...document.querySelectorAll('body, body *:not([data-xray])')].map((el) => getComputedStyle(el).backgroundColor));
    const before = [await page.evaluate(() => window.hostState()), await colours()];
    await page.evaluate(() => {
      window.__xray!.start();
      (window.__xray as never as { pin(el: Element): void }).pin(document.querySelector('.light')!);
    });
    await page.getByRole('button', { name: 'dark', exact: true }).click();
    expect(await page.evaluate(() => window.surface())).toBe(RGB.dark);
    if (how === 'stop') await page.evaluate(() => window.__xray!.stop());
    else for (let i = 0; i < 2; i++) await page.keyboard.press('Escape');
    expect(await page.evaluate(() => window.__xray!.active)).toBe(false);
    expect([await page.evaluate(() => window.hostState()), await colours()]).toEqual(before);
    // And what it says afterwards is about the page as it now is.
    expect(await background(page, '.light')).toMatchObject({ kind: 'variant-locked', variants: { active: 'light' } });
  });

  it('names in diagnose() what it cannot follow', async () => {
    const page = await open(html('', { body: '<link rel="stylesheet" href="http://cdn.test/dark.css" media="(prefers-color-scheme: dark)">' }), 'light', {
      'http://cdn.test/dark.css': `:root { ${DARK} }`,
    });
    expect(await page.evaluate(() => window.__xray!.diagnose().unmodelledScheme)).toEqual([
      { sheet: 'http://cdn.test/dark.css', why: 'it is from another origin' },
    ]);
  });

  it('leaves a value the page chose for the other scheme to the page', async () => {
    const css = `${MEDIA} .t { background: #ffffff } @media (prefers-color-scheme: dark) { .t { background: #ff0000 } }`;
    const page = await open(html(css, { body: '<p class="t"></p>' }), 'light');
    expect(await background(page, '.t')).toMatchObject({
      kind: 'literal',
      severity: 'low',
      message: "rgb(255, 255, 255) is exactly --surface. In dark the page's own rules make it rgb(255, 0, 0), not the token.",
    });
  });

  it('says so when the configured axes leave it out', async () => {
    const page = await open(html(`${MEDIA}${DENSITY}`), 'light');
    await page.evaluate(() => window.__xrayClient.start({ hotkeys: [], axes: [['compact', 'cosy']] } as never));
    expect(schemeWarning(await inspect(page, '.light'))).toContain('only the configured axes are checked');
  });

  it('has nothing to say about a page that ignores the setting', async () => {
    const page = await open(html(`:root { ${LIGHT} color-scheme: light dark } @media (prefers-color-scheme: dark) { img { opacity: 0.8 } }`), 'light');
    expect(await axesOf(page)).toEqual([]);
    expect((await inspect(page, '.light')).warnings).toEqual([]);
  });
});
