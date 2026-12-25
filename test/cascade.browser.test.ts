/**
 * The cascade and the values in it, held against what a real browser computes.
 *
 * Each of these once named a declaration that had lost, or a token that had nothing to do
 * with the property, or missed a token altogether.
 */
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Finding } from '../src/client/analyse';
import { findChromium, openPage } from './browser';

const chromium = await findChromium();

/** Three tokens, which is what a selector needs to be taken for a theme. */
const THEME = `:root { --background: #fff; --foreground: #111; --border: #ccc }
  .dark { --background: #111; --foreground: #eee; --border: #333 }`;
const SCALE = ':root { --spacing-100: 8px; --spacing-200: 16px; --spacing-300: 24px }';

describe.skipIf(!chromium)('the cascade, in a real browser', () => {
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

  const open = async (css: string, body = '<div id="x">x</div>', attrs = '') => {
    await page?.close();
    page = await openPage(browser, `<!doctype html><html ${attrs}><head><style>${css}</style></head><body>${body}</body></html>`);
  };
  const findings = (selector = '#x'): Promise<Finding[]> =>
    page.evaluate((selector) => window.__xray!.inspect(document.querySelector(selector)!).findings, selector);
  const find = async (prop: string, selector?: string) => (await findings(selector)).find((f) => f.prop === prop);

  describe('tokens written in other colour spaces', () => {
    const LAB = `:root { --background: lab(100% 0 0); --foreground: lab(5% 0 0); --border: lab(80% 0 0) }
      .dark { --background: lab(5% 0 0); --foreground: lab(95% 0 0); --border: lab(30% 0 0) }`;
    // What Turbopack makes of `oklch()`: an sRGB value for old browsers, and this over it.
    const TURBOPACK = `${THEME} @supports (color: lab(0% 0 0)) { ${LAB} }`;

    it.each([
      ['lab()', LAB],
      ['lab() inside @supports, as Turbopack writes it', TURBOPACK],
      ['lch()', LAB.replace(/lab\((\S+) 0 0\)/g, 'lch($1 0 0)')],
    ])('are recognised: %s', async (_, css) => {
      await open(`${css} #x { background-color: #ffffff }`);
      expect(await find('background-color')).toMatchObject({
        kind: 'variant-locked',
        severity: 'high',
        tokens: ['--background'],
      });
    });

    it.each([
      ['oklch()', 'oklch(1 0 0)', 'oklch(0.145 0 0)'],
      ['lab()', 'lab(100% 0 0)', 'lab(2.75381% 0 0)'],
      ['hsl()', 'hsl(0 0% 100%)', 'hsl(0 0% 4%)'],
    ])('are not called wrong where the literal is the same colour: %s', async (_, light, dark) => {
      await open(
        `:root { --background: ${light}; --foreground: #111; --border: #ccc } .dark { --background: ${dark}; --foreground: #eee; --border: #333 }
         #x { background: #fff } #y { background: ${dark} }`,
        '<div id="x"></div><div class="dark"><div id="y"></div></div>',
      );
      const onLight = await find('background-color');
      expect(onLight).toMatchObject({ kind: 'variant-locked', variants: { active: 'base', wrongIn: ['dark'] } });
      expect(onLight!.message).toContain('breaks dark.');
      expect(await find('background-color', '#y')).toMatchObject({ kind: 'literal', tokens: ['--background'], message: expect.stringContaining('is --background at dark, not at base.') });
    });
  });

  describe('a shorthand holding a var()', () => {
    const TOKENS = `${THEME} :root { --t: 6px; --brand-surface: #3366cc; --ring: #cc3366; --face: 700 20px/30px serif }`;

    it('beats the longhand it comes after', async () => {
      await open(`${TOKENS} .card { background-color: #fff } .card.special { background: var(--brand-surface) }`, '<div id="x" class="card special"></div>');
      expect(await find('background-color')).toBeUndefined();
      expect(await find('background')).toMatchObject({ kind: 'tokenized', tokens: ['--brand-surface'], computed: 'rgb(51, 102, 204)' });
    });

    // One line per property xray checks and shorthand that can set it.
    it.each<[string, string, string]>([
      ['padding-top', 'padding', 'var(--t)'],
      ['margin-left', 'margin', 'var(--t)'],
      ['row-gap', 'gap', 'var(--t)'],
      ['column-gap', 'grid-gap', 'var(--t)'],
      ['top', 'inset', 'var(--t)'],
      ['border-top-left-radius', 'border-radius', 'var(--t)'],
      ['border-top-width', 'border-width', 'var(--t)'],
      ['border-right-width', 'border-right', 'var(--t) solid red'],
      ['border-bottom-width', 'border', 'var(--t) solid red'],
      ['border-top-color', 'border-color', 'var(--ring)'],
      ['border-left-color', 'border-left', '1px solid var(--ring)'],
      ['border-bottom-color', 'border', '1px solid var(--ring)'],
      ['background-color', 'background', 'var(--ring)'],
      ['outline-color', 'outline', '2px solid var(--ring)'],
      ['text-decoration-color', 'text-decoration', 'underline var(--ring)'],
      ['font-size', 'font', 'var(--face)'],
      ['line-height', 'font', 'var(--face)'],
    ])('decides %s through %s', async (prop, shorthand, value) => {
      const literal = prop.includes('color') ? '#fff' : '8px';
      await open(`${TOKENS} #x { border-style: solid; ${prop}: ${literal} } div#x { ${shorthand}: ${value} }`);
      const specified = await page.evaluate(
        () => window.__xray!.inspect(document.querySelector('#x')!).findings.map((f) => f.specified!.value),
      );
      expect(specified).not.toContain(literal === '#fff' ? 'rgb(255, 255, 255)' : literal);
      expect(await findings()).toContainEqual(expect.objectContaining({ kind: 'tokenized', tokens: [value.match(/--\w+/)![0]] }));
    });
  });

  describe('!important and layers', () => {
    // Each block is a different length, so what the browser computes says which one won.
    const LAYERS = ['', 'one', 'two', 'one.inner', 'two.inner'];
    const pairs = LAYERS.flatMap((a, i) => LAYERS.slice(i).map((b) => [a, b] as const));

    it('names the declaration the browser went with, for every pair of layers', async () => {
      const wrong: string[] = [];
      const block = (layer: string, px: number, important: boolean, selector: string) => {
        const rule = `${selector} { padding-top: ${px}px${important ? ' !important' : ''} }`;
        return layer ? `@layer ${layer} { ${rule} }` : rule;
      };
      const css = ['@layer one, two;'];
      const ids: string[] = [];
      for (const [a, b] of pairs) {
        for (const [ia, ib] of [[false, false], [true, true], [true, false], [false, true]] as const) {
          for (const flipped of [false, true]) {
            const id = `t${ids.length}`;
            ids.push(id);
            // The second is the more specific, which only counts within one layer.
            const both = [block(a, 3, ia, `.${id}`), block(b, 5, ib, `#${id}.${id}`)];
            css.push(...(flipped ? both.reverse() : both));
          }
        }
      }
      await open(css.join('\n'), ids.map((id) => `<p id="${id}" class="${id}"></p>`).join(''));
      const got = await page.evaluate(
        (ids) => ids.map((id) => window.__xray!.inspect(document.getElementById(id)!).findings.map((f) => [f.specified!.value, f.computed])),
        ids,
      );
      got.forEach((rows, i) => {
        if (rows.length !== 1 || rows[0]![0] !== rows[0]![1]) wrong.push(`${ids[i]}: ${JSON.stringify(rows)}`);
      });
      expect(ids.length).toBe(120);
      expect(wrong).toEqual([]);
    });

    it('beats a more specific rule in no layer', async () => {
      await open(`${SCALE} @layer utilities { .a { padding: 16px !important } } #x { padding: 8px !important }`, '<p id="x" class="a"></p>');
      expect(await find('padding')).toMatchObject({ computed: '16px', tokens: ['--spacing-200'], specified: { value: '16px' } });
    });

    it('loses to an important style attribute', async () => {
      await open(`@layer u { #x { padding: 16px !important } }`, '<p id="x" style="padding: 8px !important"></p>');
      expect(await find('padding')).toMatchObject({ computed: '8px', specified: { value: '8px', origin: 'inline' } });
    });
  });

  describe('logical properties', () => {
    it('override the physical side they stand for', async () => {
      await open(`${SCALE} .p { padding: 8px } .px { padding-inline: var(--spacing-200) }`, '<p id="x" class="p px"></p>');
      const found = await findings();
      expect(found.map((f) => [f.prop, f.kind, f.tokens[0], f.computed])).toEqual([
        ['padding (top, bottom)', 'literal', '--spacing-100', '8px'],
        ['padding-inline', 'tokenized', '--spacing-200', '16px'],
      ]);
    });

    it('are reported by the side they come to when hardcoded', async () => {
      await open(`${SCALE} #x { padding-inline: 8px } #y { padding-left: 8px; padding-right: 8px }`, '<p id="x"></p><p id="y"></p>');
      const strip = ({ specified, ...rest }: Finding) => ({ ...rest, value: specified!.value });
      const logical = (await findings('#x')).map(strip);
      expect(logical).toHaveLength(1);
      expect(logical).toEqual((await findings('#y')).map(strip));
    });

    it('are weighed as the browser weighs them, in every direction', async () => {
      const FLOWS = ['ltr', 'rtl'].flatMap((direction) =>
        ['horizontal-tb', 'vertical-rl', 'vertical-lr', 'sideways-rl', 'sideways-lr'].map((mode) => `writing-mode: ${mode}; direction: ${direction}`),
      );
      // Every declaration a different length, so a wrong answer cannot look right.
      const BLOCKS = [
        `padding: 1px 2px 3px 4px; padding-inline: 5px 6px; padding-block: 7px 8px`,
        `padding-inline: 5px 6px; padding-block: 7px 8px; padding: 1px 2px 3px 4px`,
        `padding-block-start: 5px; padding-top: 1px; padding-left: 2px; padding-inline-start: 6px`,
        `padding-left: 1px !important; padding-inline: 2px 3px; padding-top: 4px !important; padding-block: 5px 6px`,
        `margin: 1px 2px 3px 4px; margin-inline-end: 5px; margin-block-end: 6px`,
        `border: 1px solid; border-inline-width: 2px 3px; border-block-end-width: 4px`,
        `border-radius: 1px 2px 3px 4px; border-start-start-radius: 5px; border-end-start-radius: 6px`,
        `border-start-end-radius: 5px; border-end-end-radius: 6px`,
        `min-width: 1px; min-block-size: 2px; max-inline-size: 300px; max-height: 400px`,
        `position: relative; inset: 1px 2px 3px 4px; inset-inline-start: 5px; inset-block-start: 7px`,
      ];
      const css: string[] = [];
      const ids: string[] = [];
      for (const flow of FLOWS) {
        for (const block of BLOCKS) {
          const id = `t${ids.length}`;
          ids.push(id);
          css.push(`#${id} { ${flow}; ${block} }`);
        }
      }
      // The same contest between rules, with the logical one first and then last.
      css.push('.a { padding: 1px } .b { padding-inline: 2px } .c { padding-inline: 3px } .d { padding: 4px }');
      await open(css.join('\n'), ids.map((id) => `<p id="${id}"></p>`).join('') + '<p class="a b"></p><p class="c d"></p>');
      const { checked, wrong } = await page.evaluate(() => {
        const wrong: string[] = [];
        let checked = 0;
        for (const el of document.querySelectorAll('p')) {
          const rows = window.__xray!.inspect(el).findings;
          for (const { prop, specified, computed } of rows) {
            checked++;
            if (specified!.value !== computed) wrong.push(`${el.outerHTML} ${prop}: ${specified!.value}, not ${computed}`);
          }
          if (!rows.length) wrong.push(`${el.outerHTML}: nothing`);
        }
        return { checked, wrong };
      });
      expect(wrong).toEqual([]);
      expect(checked).toBeGreaterThan(300);
    });

    it('take the shorthand with them', async () => {
      await open(
        `:root { --line: #ccc; --edge: 2px } #x { border: 1px solid #000 } div#x { border-inline: var(--edge) solid var(--line); border-end-start-radius: var(--edge) }`,
      );
      const found = await findings();
      expect(found.filter((f) => f.kind === 'tokenized').map((f) => f.prop).sort()).toEqual(['border-bottom-left-radius', 'border-inline']);
      expect(found.filter((f) => f.kind !== 'tokenized').map((f) => f.prop).sort()).toEqual(['border-color (top, bottom)', 'border-width (top, bottom)']);
    });

    it('count as the other theme taking care of itself', async () => {
      await open(
        `:root { --space-100: 8px; --space-200: 16px; --space-300: 24px } .touch { --space-100: 16px; --space-200: 32px; --space-300: 48px }
         .t { padding-left: 8px } .touch .t { padding-inline: 16px }`,
        '<p id="x" class="t"></p>',
      );
      expect(await find('padding-left')).toMatchObject({ kind: 'literal', tokens: ['--space-100'] });
    });
  });

  it('says nothing of a side whose winning shorthand cannot be read', async () => {
    // Once one side is set apart, the CSSOM gives nothing back for the others.
    await open(`${SCALE} #x { margin: 8px } div#x { margin: 0 var(--spacing-200); margin-left: 24px }`);
    expect((await findings()).map((f) => [f.prop, f.specified!.value])).toEqual([['margin-left', '24px']]);
  });

  it.each(['style', 'id', 'tagName', 'classList', 'className', 'matches'])(
    'reads a form past a control named "%s"',
    async (name) => {
      await open(
        `${SCALE} @scope (main) { form.f { padding: 8px } } #x { margin: 16px }`,
        `<main><form id="x" class="f" style="row-gap: 24px" data-xray-src="a.tsx:1:1"><input name="${name}"></form></main>`,
      );
      const report = await page.evaluate(() => {
        const { tag, source, findings } = window.__xray!.inspect(document.querySelector('form')!);
        return { tag, source, found: findings.map((f) => `${f.prop} ${f.tokens[0]}`) };
      });
      expect(report).toEqual({
        tag: 'form#x.f',
        source: 'a.tsx:1:1',
        found: ['margin --spacing-200', 'padding --spacing-100', 'row-gap --spacing-300'],
      });
    },
  );

  describe('a winner the browser disagrees with', () => {
    /** A sheet xray may not read, so what is in it can only be seen by what it does. */
    const withUnreadable = async (css: string, unreadable: string, body = '<p id="x" class="t"></p>') => {
      page = await openPage(browser, `<!doctype html><style>${css}</style><link rel="stylesheet" href="http://cdn.test/a.css">${body}`, [], {
        files: { 'http://cdn.test/a.css': unreadable },
      });
    };

    it.each([
      ['a colour', 'background: #fff', 'background: #3366cc'],
      ['a length', 'padding: 8px', 'padding: 16px'],
      ['a length in rem', 'padding: 0.5rem', 'padding: 16px'],
      ['a length in em', 'font-size: 20px; letter-spacing: 0.4em', 'font-size: 20px; letter-spacing: 1px'],
      ['a token', 'background: var(--background)', 'background: #3366cc'],
      ['a token holding a length', 'padding: var(--spacing-100)', 'padding: 16px'],
    ])('is not reported: %s', async (_, mine, theirs) => {
      await withUnreadable(`${THEME} ${SCALE} .t { ${mine} }`, `#x { ${theirs} }`);
      expect((await findings()).filter((f) => f.prop !== 'font-size')).toEqual([]);
    });

    it.each([
      ['a colour in another notation', 'background: hsl(0 0% 100%)'],
      ['a length layout has rounded', 'padding: 10.31px'],
      ['a length in rem', 'padding: 0.8125rem'],
      ['a font size in em', 'font-size: 1.5em'],
      ['a token in a shorthand', 'background: var(--background) none'],
      ['a token that resolves to another', 'padding: var(--alias)'],
      ['a width the layout has changed', 'width: 5000px; max-width: 50%'],
    ])('is not what this is: %s', async (_, css) => {
      await open(`${THEME} ${SCALE} :root { --alias: calc(var(--spacing-100) * 2) } #x { ${css} }`);
      expect(await findings()).not.toEqual([]);
    });

    it.each([
      ['a transition', '#x { background: #fff; transition: background-color 100s linear } #x.on { background: #3366cc }'],
      ['an animation', '@keyframes k { from { background-color: red } to { background-color: blue } } #x.on { background: #3366cc; animation: k 100s }'],
    ])('is not what %s in progress is', async (_, css) => {
      await open(`${THEME} ${css}`);
      const specified = await page.evaluate(() => {
        const el = document.querySelector('#x')!;
        void getComputedStyle(el).backgroundColor;
        el.classList.add('on');
        return window.__xray!.inspect(el).findings.map((f) => f.specified!.value);
      });
      expect(specified).toEqual(['rgb(51, 102, 204)']);
    });
  });

  it('does not explain a background with the text that goes on it', async () => {
    await open(
      `:root { --md-sys-color-surface: #fef7ff; --md-sys-color-on-surface: #1d1b20; --md-sys-color-outline: #79747e }
       .dark { --md-sys-color-surface: #141218; --md-sys-color-on-surface: #e6e0e9; --md-sys-color-outline: #938f99 }
       #x { background-color: #1d1b20 } #y { color: #1d1b20 }`,
      '<div id="x"></div><div id="y"></div>',
    );
    expect(await find('background-color')).toMatchObject({ kind: 'literal', severity: 'low' });
    expect(await find('color', '#y')).toMatchObject({ kind: 'variant-locked', tokens: ['--md-sys-color-on-surface'] });
  });

  describe('a near miss', () => {
    it.each([
      ['a chart colour', '--chart-grid-line'],
      ['the text that goes on a surface', '--surface-foreground'],
      ['a palette entry', '--gray-50'],
    ])('is not claimed of a colour next to %s', async (_, name) => {
      await open(`:root { ${name}: #fafafa } #x { background: #fff }`);
      expect(await find('background-color')).toMatchObject({ kind: 'untokenized', severity: 'low', nearest: { name } });
    });

    it('names the token that belongs, though others hold the same colour', async () => {
      await open(':root { --chart-grid-line: #fdfdfd; --brand-text: #fdfdfd; --background: #fdfdfd } #x { background: #fff }');
      expect(await find('background-color')).toMatchObject({ kind: 'off-scale', severity: 'medium', nearest: { name: '--background' } });
    });

    it.each([
      ['letter-spacing: 1px', '--tracking-wide: 0.4px', 'untokenized'],
      ['letter-spacing: 0.5px', '--tracking-wide: 0.4px', 'off-scale'],
      ['border: 2px solid', '--border-thin: 1px', 'untokenized'],
      ['border-radius: 3px', '--radius-100: 2px', 'off-scale'],
      ['padding: 13px', '--space-150: 12px', 'off-scale'],
      ['padding: 14px', '--space-150: 12px', 'untokenized'],
    ])('is measured against the size of the token: %s beside %s', async (css, token, kind) => {
      await open(`:root { ${token} } #x { ${css} }`);
      expect((await findings())[0]).toMatchObject({ kind });
    });
  });

  describe('a var() that is not a token', () => {
    // As Tailwind 3 compiles them.
    it.each([
      ['bg-white', '.bg-white { --tw-bg-opacity: 1; background-color: rgb(255 255 255 / var(--tw-bg-opacity, 1)) }', 'background-color', '--background'],
      ['bg-white, before 3.4', '.bg-white { --tw-bg-opacity: 1; background-color: rgba(255, 255, 255, var(--tw-bg-opacity)) }', 'background-color', '--background'],
      ['text-[#111]', '.text-\\[\\#111\\] { --tw-text-opacity: 1; color: rgb(17 17 17 / var(--tw-text-opacity, 1)) }', 'color', '--foreground'],
      ['a background shorthand', '.t { --o: 1; background: rgb(255 255 255 / calc(var(--o) * 1)) }', 'background-color', '--background'],
      ['an alpha nobody set', '.t { background-color: rgb(255 255 255 / var(--gone, 1)) }', 'background-color', '--background'],
      ['a variable of the rule\'s own', '.t { --mine: #fff; background-color: var(--mine) }', 'background-color', '--background'],
    ])('leaves the colour hardcoded: %s', async (_, css, prop, token) => {
      await open(`${THEME} ${css}`, '<p id="x" class="t bg-white text-[#111] text-black/50 bg-[#abc]"></p>');
      const finding = await find(prop);
      expect(finding).toMatchObject({ kind: 'variant-locked', severity: 'high', tokens: [token], variants: { wrongIn: ['dark'] } });
      expect(finding!.message).not.toContain('var(');
    });

    it.each([
      ['text-black/50', '.text-black\\/50 { color: rgb(0 0 0 / 0.5) }', 'color', 'rgba(0, 0, 0, 0.5)'],
      ['bg-[#abc]', '.bg-\\[\\#abc\\] { --tw-bg-opacity: 1; background-color: rgb(170 187 204 / var(--tw-bg-opacity, 1)) }', 'background-color', 'rgb(170, 187, 204)'],
    ])('reports a colour that is no token as one: %s', async (_, css, prop, computed) => {
      await open(`${THEME} ${css}`, '<p id="x" class="t bg-white text-[#111] text-black/50 bg-[#abc]"></p>');
      expect(await find(prop)).toMatchObject({ kind: 'untokenized', computed });
    });

    it('leaves a length hardcoded when it is only multiplied', async () => {
      await open(
        `${SCALE} .space-y-2 > * + * { --tw-space-y-reverse: 0; margin-top: calc(0.5rem * calc(1 - var(--tw-space-y-reverse))); margin-bottom: calc(0.5rem * var(--tw-space-y-reverse)) }
         .space-y-4 > * + * { --tw-space-y-reverse: 0; margin-top: calc(1rem * calc(1 - var(--tw-space-y-reverse))) }`,
        '<div class="space-y-2"><p></p><p id="x"></p></div>',
      );
      expect((await findings()).map((f) => [f.prop, f.kind, f.tokens[0]])).toEqual([['margin-top', 'literal', '--spacing-100']]);
    });

    it.each([
      ['a channel token', '.t { background-color: rgb(var(--brand-rgb) / 0.5) }', ['--brand-rgb']],
      ['a channel token with an alpha', '.t { --tw-bg-opacity: 1; background-color: hsl(var(--brand-hsl) / var(--tw-bg-opacity, 1)) }', ['--brand-hsl', '--tw-bg-opacity']],
      ['one channel', '.t { background-color: hsl(var(--hue) 50% 50% / 0.5) }', ['--hue']],
      ['the rule\'s own, made from a token', '.t { --mine: var(--background); background-color: var(--mine) }', ['--mine']],
      ['the rule\'s own, for others to set', '.t { --mine: #fff; background-color: var(--mine) } .dark .t { --mine: #111 }', ['--mine']],
      ['the rule\'s own, set by another rule here', '.t { --mine: #fff; background-color: var(--mine) } #x { --mine: var(--background) }', ['--mine']],
      ['a scale token', '.t { background-color: rgb(255 255 255 / var(--alpha)); padding: calc(8px * var(--density)) }', ['--density'], 'padding'],
    ])('is a token: %s', async (_, css, tokens, prop = 'background-color') => {
      await open(`${THEME} :root { --brand-rgb: 255 255 255; --brand-hsl: 0 0% 100%; --hue: 20; --alpha: 1; --density: 2 } ${css}`, '<p id="x" class="t"></p>');
      expect(await find(prop)).toMatchObject({ kind: 'tokenized', severity: 'ok', tokens });
    });

    it('is still missing when it is', async () => {
      await open(`${THEME} .t { background-color: rgb(255 255 255 / var(--gone)) }`, '<p id="x" class="t"></p>');
      expect(await find('background-color')).toMatchObject({ kind: 'unresolved', severity: 'high' });
    });
  });

  it('reads a size as it was written, not as layout left it', async () => {
    await open(
      `:root { --size-240: 240px; --size-320: 320px; --size-160: 160px; --border-thin: 1.6px }
       .row { display: flex; width: 240px } #x { width: 20rem; height: 10em; border-top: 0.1rem solid }`,
      '<div class="row"><div id="x"></div></div>',
    );
    expect(await find('width')).toMatchObject({ computed: '240px', kind: 'literal', tokens: ['--size-320'] });
    expect(await find('height')).toMatchObject({ kind: 'literal', tokens: ['--size-160'] });
    expect(await find('border-top-width')).toMatchObject({ kind: 'literal', tokens: ['--border-thin'] });
  });

  it('compares nothing with a token made from the text colour', async () => {
    // Half of the probe's own colour and half white, which is a grey no element here has.
    await open(
      `:root { --border-soft: color-mix(in srgb, currentColor 50%, white); --border-text: currentColor }
       #x { color: red; border: 1px solid rgb(128, 129, 129) } #y { color: red; border: 1px solid rgb(1, 2, 3) }`,
      '<div id="x"></div><div id="y"></div>',
    );
    for (const selector of ['#x', '#y']) {
      expect(await find('border-color', selector)).toMatchObject({ kind: 'untokenized', tokens: [], nearest: null });
    }
  });

  it('has nothing to say about the width of a border that is not drawn', async () => {
    await open(
      `:root { --border-100: 1px } #x { border-width: 1px; border-style: none } #y { border-width: 1px; border-style: hidden solid }
       #z { border: var(--gone) solid red }`,
      '<div id="x"></div><div id="y"></div><div id="z"></div>',
    );
    expect(await findings()).toEqual([]);
    expect((await findings('#y')).map((f) => f.prop)).toEqual(['border-width (right, left)']);
    // Not drawn because its declaration was dropped, which is the finding.
    expect(await findings('#z')).toContainEqual(expect.objectContaining({ prop: 'border', kind: 'unresolved', severity: 'high' }));
  });
});
