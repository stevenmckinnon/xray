/**
 * CSS the engine was not written against, and elements that are barely elements.
 *
 * Every page here has to get a report without a throw, which is the easy half. The other
 * half is that a verdict must not be wrong, and the way it goes wrong is always the same:
 * a selector that means one thing to the browser and another to `matches()`, or a value
 * read from somewhere that has none, produces an answer that looks exactly like a real
 * one. So each test also pins what xray may and may not say.
 */
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Finding } from '../src/client/analyse';
import { buildFixture } from '../scripts/bench-fixture.mjs';
import { findChromium, openPage } from './browser';

const chromium = await findChromium();

const TOKENS = `
  :root { --space-100: 8px; --space-200: 16px; --radius-100: 4px; --surface: #ffffff; --text-primary: #141414; --border-subtle: #dddddd; }
  html.dark { --surface: #121212; --text-primary: #f0f0f0; --border-subtle: #3c3c3c; }
  .compact { --space-100: 4px; --space-200: 8px; --radius-100: 2px; }
  .cosy { --space-100: 12px; --space-200: 24px; --radius-100: 6px; }
`;

describe.skipIf(!chromium)('hostile CSS, in a real browser', () => {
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

  /** Inspect `target`, sweep the page, and insist that neither failed. */
  async function inspect(css: string, body: string, target = '#t', attrs = '') {
    page = await openPage(
      browser,
      `<!doctype html><html ${attrs}><head><style>${TOKENS}</style><style>${css}</style></head><body>${body}</body></html>`,
    );
    return again(target);
  }

  async function again(target = '#t') {
    const { report, recording } = await page.evaluate((selector) => {
      const el = document.querySelector(selector)!;
      return { report: window.__xray!.inspect(el), recording: window.__xray!.record({ minSeverity: 'ok' }) };
    }, target);
    // A sweep survives an element that throws, so a throw would only show up here.
    expect(recording.warnings.filter((w) => w.startsWith('Failed'))).toEqual([]);
    const on = (prop: string): Finding | undefined => report.findings.find((f) => f.prop === prop);
    return { ...report, on, recording };
  }

  it('invalid selectors and declarations cost only themselves', async () => {
    const { on } = await inspect(
      `.t:::nope { padding: 1px } .t { padding: 8px; color: notacolour; gap: ; } .t::part(x) { padding: 2px }
       .t::-webkit-scrollbar { padding: 3px } @nonsense { .t { padding: 5px } } .t { margin: 16px `,
      '<div id="t" class="t"></div>',
    );
    expect(on('padding')).toMatchObject({ specified: { value: '8px' }, tokens: ['--space-100'] });
    expect(on('margin')).toMatchObject({ specified: { value: '16px' } });
  });

  it('@container: does not report a rule whose condition does not hold', async () => {
    const { on } = await inspect(
      `.box { container-type: inline-size; width: 300px } .t { padding: 12px }
       @container (min-width: 5000px) { .t { padding: 8px; color: var(--not-a-token) } }`,
      '<div class="box"><div id="t" class="t"></div></div>',
    );
    expect(on('padding')?.specified?.value).toBe('12px');
    expect(on('color')).toBeUndefined();
  });

  it('@container: reports one that does, and says it could not evaluate the condition', async () => {
    const { on, warnings } = await inspect(
      `.box { container-type: inline-size; width: 300px } .t { padding: 12px }
       @container (min-width: 10px) { .t { padding: 8px } }`,
      '<div class="box"><div id="t" class="t"></div></div>',
    );
    expect(on('padding')).toMatchObject({ specified: { value: '8px', conditional: true } });
    expect(warnings.join()).toMatch(/condition/);
  });

  it('@scope: applies inside the scope and nowhere else', async () => {
    const css = `.x { padding: 12px }
      @scope (.card) to (.slot) { .x { padding: 8px } :scope { padding: 16px } }
      @scope { :scope { padding: 2px } .x { margin: 2px } }`;
    const { on } = await inspect(
      css,
      `<div id="card" class="card"><p id="t" class="x"></p><div class="slot"><p id="below" class="x"></p></div></div><p id="outside" class="x"></p>`,
    );
    expect(on('padding')?.specified?.value).toBe('8px');
    expect((await again('#below')).on('padding')?.specified?.value).toBe('12px');
    expect((await again('#outside')).on('padding')?.specified?.value).toBe('12px');
    expect((await again('#card')).on('padding')?.specified?.value).toBe('16px');
  });

  it('@property: reads the value the element has, not the one a child would get', async () => {
    // Not inherited, so a probe asking for `var(--gap)` is told the initial value. It used
    // to report 8px as equalling a token that holds 24px here.
    const { on } = await inspect(
      `@property --gap-local { syntax: "<length>"; inherits: false; initial-value: 8px }
       @property --broken { syntax: "nope"; inherits: maybe }
       .t { --gap-local: 24px } .t { padding: 24px; margin: 13px }`,
      '<div id="t" class="t"></div>',
    );
    expect(on('padding')?.tokens).toEqual(['--gap-local']);
    expect(on('margin')?.tokens).toEqual([]);
  });

  it('nesting: a nested rule applies under its parent and only there', async () => {
    const { on } = await inspect(
      `.btn { color: #141414; &.active { padding: 8px } & .icon { margin: 8px }
         @media (min-width: 1px) { border-radius: 4px } gap: 16px }
       .a, .b { > i { padding: 16px; &:not(.off) { margin: 2px } } }`,
      `<div id="t" class="btn active"><span id="icon" class="icon"></span></div>
       <div id="bystander" class="active"></div><span id="loose" class="icon"></span><div class="b"><i id="i"></i></div>`,
    );
    expect(on('padding')?.specified?.value).toBe('8px');
    // Written after a nested rule, so the CSSOM keeps them in a rule of their own.
    expect(on('border-radius')?.specified?.value).toBe('4px');
    expect(on('gap')?.specified?.value).toBe('16px');
    expect((await again('#icon')).on('margin')?.specified?.value).toBe('8px');
    expect((await again('#i')).on('padding')?.specified?.value).toBe('16px');
    expect((await again('#i')).on('margin')?.specified?.value).toBe('2px');
    expect((await again('#bystander')).findings).toEqual([]);
    expect((await again('#loose')).findings).toEqual([]);
  });

  it(':has(), and a probe inserted under one', async () => {
    const { on } = await inspect(
      `.t:has(> .on) { padding: 8px } .t:has(> div:last-child) { padding: 1px } body:has(.absent) .t { margin: 8px }`,
      '<section id="t" class="t"><span class="on"></span></section>',
    );
    expect(on('padding')?.specified?.value).toBe('8px');
    expect(on('margin')).toBeUndefined();
  });

  it('color-mix(): compares what it computes to', async () => {
    const { on } = await inspect(
      `:root { --mixed-background: color-mix(in srgb, #ffffff 50%, #000000) }
       .t { background-color: color-mix(in srgb, white, black); color: color-mix(in nonsense, red, blue) }`,
      '<div id="t" class="t"></div>',
    );
    expect(on('background-color')?.tokens).toEqual(['--mixed-background']);
    expect(on('color')).toBeUndefined();
  });

  it('light-dark(): never calls a value that follows the scheme locked to one', async () => {
    const { findings } = await inspect(
      `:root { color-scheme: light } html.dark { color-scheme: dark }
       .t { background-color: light-dark(#ffffff, #121212); color: color-mix(in srgb, currentcolor, transparent); border: 1px solid CanvasText }`,
      '<div id="t" class="t"></div>',
      '#t',
      'class="dark"',
    );
    expect(findings.filter((f) => f.prop !== 'border-width')).toEqual([]);
  });

  it('light-dark(): sees that a token written with it changes with the mode', async () => {
    const { on } = await inspect(
      `:root { color-scheme: light; --panel-background: light-dark(#eeeeee, #222222) } html.dark { color-scheme: dark }
       .t { background-color: #eeeeee }`,
      '<div id="t" class="t"></div>',
      '#t',
      'class="dark"',
    );
    expect(on('background-color')).toMatchObject({ kind: 'variant-locked', tokens: ['--panel-background'] });
  });

  it('relative colours: resolves the fixed ones and keeps NaN out of the report', async () => {
    const { on, recording } = await inspect(
      `.t { background-color: rgb(from white r g b); border: 1px solid oklch(from red calc(l * 0.5) c h);
           color: rgb(from var(--text-primary) r g b / 50%); outline-color: hsl(0.5turn 50% 50%) }`,
      '<div id="t" class="t"></div>',
    );
    expect(on('background-color')?.tokens[0]).toBe('--surface');
    expect(on('color')).toMatchObject({ kind: 'tokenized' });
    expect(JSON.stringify(recording)).not.toMatch(/NaN/);
  });

  it('empty elements that render no children still resolve their tokens', async () => {
    // Whatever was inspected first resolves the tokens for everything in the same theme,
    // so an `<input>` that could not host a probe used to leave the whole page without any.
    const { on } = await inspect(
      `.t { padding: 8px } #host { border-radius: 4px }`,
      '<input id="t" class="t"><div id="next" class="t"></div><div id="host"></div><br><img><svg><circle r="1"></circle></svg>',
    );
    expect(on('padding')).toMatchObject({ kind: 'variant-locked', tokens: ['--space-100'] });
    expect((await again('#next')).on('padding')?.tokens).toEqual(['--space-100']);

    await page.evaluate(() => {
      document.querySelector('#host')!.attachShadow({ mode: 'open' }).innerHTML = '<b></b>';
      window.__xray!.refresh();
    });
    expect((await again('#host')).on('border-radius')?.tokens).toEqual(['--radius-100']);
  });

  it('an element that renders no children is still compared across variants', async () => {
    const { on } = await inspect(`.t { padding: 4px; color: #141414 }`, '<div class="compact"><input id="t" class="t"></div>', '#t', 'class="dark"');
    expect(on('color')).toMatchObject({ kind: 'variant-locked', tokens: ['--text-primary'] });
    expect(on('padding')).toMatchObject({ kind: 'variant-locked', tokens: ['--space-100'] });
  });

  it('detached and unslotted elements: says so, and claims nothing else', async () => {
    await inspect(`.t { padding: var(--space-100); margin: 8px }`, '<div id="host"><p id="t" class="t"></p></div>');
    const reports = await page.evaluate(() => {
      const xray = window.__xray!;
      document.querySelector('#host')!.attachShadow({ mode: 'open' }).innerHTML = '<b></b>';
      xray.refresh();
      const unslotted = xray.inspect(document.querySelector('#t')!);
      const detached = document.querySelector('#t')!;
      detached.remove();
      xray.record({ root: detached });
      return [unslotted, xray.inspect(detached), xray.inspect(document.createElement('div'))];
    });
    for (const report of reports) {
      expect(report.findings).toEqual([]);
      expect(report.warnings.join()).toMatch(/not rendered/);
    }
  });

  it('form controls named after the properties they shadow', async () => {
    const { on } = await inspect(
      '#t { padding: 8px }',
      '<form id="t"><input name="id"><input name="children"><input name="hasAttribute"></form>',
    );
    expect(on('padding')?.tokens).toEqual(['--space-100']);
  });

  it('escaped class names, as Tailwind writes them', async () => {
    const { on } = await inspect(
      String.raw`.p-\[8px\] { padding: 8px } .md\:m-4:not(.off) { margin: 16px } .\31 \/2 { border-radius: 4px }
        .\[\&\>i\]\:p-4 { & > i { padding: 16px } } .\[\&\]\:gap-2 { gap: 8px }`,
      '<div id="t" class="p-[8px] md:m-4 1/2 [&]:gap-2 [&>i]:p-4"><i id="i"></i></div>',
    );
    expect(on('padding')?.specified?.value).toBe('8px');
    expect(on('margin')?.specified?.value).toBe('16px');
    expect(on('border-radius')?.specified?.value).toBe('4px');
    expect(on('gap')?.specified?.value).toBe('8px');
    expect((await again('#i')).on('padding')?.specified?.value).toBe('16px');
  });

  it('layers rank by order of appearance, with a layer above what is nested in it', async () => {
    const { on } = await inspect(
      `@layer low, high; @layer high { .t { padding: 8px } @layer inner { .t { padding: 1px } } }
       @layer low { .t.t.t { padding: 2px } } @layer { .t { margin: 3px } } .t { margin: 16px }
       @starting-style { .t { padding: 5px } }`,
      '<div id="t" class="t"></div>',
    );
    expect(on('padding')?.specified?.value).toBe('8px');
    expect(on('margin')?.specified?.value).toBe('16px');
  });

  it('stylesheets that are loaded but not in force', async () => {
    await inspect('.t { padding: 8px }', '<style media="print">.t { padding: 1px }</style><style id="off">.t { padding: 2px }</style><div id="t" class="t"></div>');
    await page.evaluate(() => {
      document.querySelector<HTMLStyleElement>('#off')!.sheet!.disabled = true;
      window.__xray!.refresh();
    });
    expect((await again()).on('padding')?.specified?.value).toBe('8px');
  });

  it('percentages and container units are not px lengths', async () => {
    const { on } = await inspect(
      `:root { --size-half: 50%; --size-column: 10cqw } .box { container-type: inline-size; width: 500px } .t { min-height: 50px }`,
      '<div class="box"><div id="t" class="t"></div></div>',
    );
    expect(on('min-height')?.tokens).toEqual([]);
  });

  it('a page that styles every element with !important still resolves tokens', async () => {
    const { on } = await inspect(
      '* { letter-spacing: 0 !important; color: red !important } div { --space-100: 99px } .t { --space-100: 8px } .t { padding: 8px }',
      '<div id="t" class="t"></div>',
    );
    expect(on('padding')?.tokens).toEqual(['--space-100']);
  });

  it('a token declared empty is in scope', async () => {
    const { on } = await inspect('.t { --none: ; box-shadow: none; padding: var(--none) 8px }', '<div id="t" class="t"></div>');
    expect(on('padding')?.kind).toBe('tokenized');
  });

  describe('values that equal a token only by accident', () => {
    it('a near miss has to be a token meant for the property', async () => {
      const { on } = await inspect(
        ':root { --radius-control: 3px } .t { letter-spacing: 0.2em; padding: 7.5px }',
        '<div id="t" class="t"></div>',
      );
      expect(on('letter-spacing')?.kind).toBe('untokenized');
      expect(on('padding')).toMatchObject({ kind: 'off-scale', nearest: { name: '--space-100' } });
    });

    it("a rule's own bookkeeping variable is not a token it should have used", async () => {
      // What Tailwind v4 compiles `tracking-[0.2em]`, `leading-[20px]` and `md:leading-[..]` to.
      const { on, findings } = await inspect(
        String.raw`:root { --text-size-lg: 20px }
          .tracking-\[0\.2em\] { --tw-tracking: 0.2em; letter-spacing: 0.2em; }
          .leading { --row-leading: 20px; line-height: 20px }
          .nested { --card-padding: 10px; @media (min-width: 1px) { padding: 10px } }
          .near { --near-gap: 7px; gap: 7.5px }`,
        `<div id="t" class="tracking-[0.2em] leading nested near"></div><div id="inline" style="--box-width: 200px; width: 200px"></div>`,
      );
      expect(JSON.stringify(findings)).not.toMatch(/--tw-tracking|--row-leading|--card-padding|--near-gap/);
      expect(on('letter-spacing')).toMatchObject({ kind: 'untokenized', tokens: [] });
      // A count that included the rule's own variable would be of two.
      expect(on('line-height')?.message).toMatch(/equals 1 token by value/);
      expect(on('gap')?.nearest?.name).toBe('--space-100');
      expect(JSON.stringify((await again('#inline')).findings)).not.toMatch(/--box-width/);
    });

    it('does not call such a value locked when the variable varies too', async () => {
      const { on } = await inspect(
        `.t { --own-padding: 10px; padding: 10px } .cosy .t { --own-padding: 14px }`,
        '<div class="compact"><div id="t" class="t"></div></div>',
      );
      expect(on('padding')).toMatchObject({ kind: 'untokenized', tokens: [] });
    });

    it('still offers a token that another rule declares on the same element', async () => {
      const { on } = await inspect(
        '.btn { --btn-padding: 10px } .btn { padding: 10px }',
        '<div id="t" class="btn"></div>',
      );
      expect(on('padding')?.tokens).toEqual(['--btn-padding']);
    });

    it("leaves out another utility's variables, but not a theme that is prefixed tw", async () => {
      const { on } = await inspect(
        String.raw`:root, :host { --tw-spacing-lg: 10px }
          .gap-x { --tw-gap-x: 30px; column-gap: 1px } .p-\[30px\] { padding: 30px } .m-\[10px\] { margin: 10px }`,
        '<div id="t" class="gap-x p-[30px] m-[10px]"></div>',
      );
      expect(on('padding')?.tokens).toEqual([]);
      expect(on('margin')?.tokens).toEqual(['--tw-spacing-lg']);
    });

    it('a viewport-sized token does not explain an absolute length', async () => {
      const size = await (async () => {
        page = await openPage(browser, '<!doctype html>');
        const height = await page.evaluate(() => innerHeight);
        await page.close();
        return height;
      })();
      const { on, findings } = await inspect(
        String.raw`@property --reg-height { syntax: "<length>"; inherits: true; initial-value: 0px }
          :root { --fd-docs-height: 100dvh; --panel-height: calc(var(--fd-docs-height) - 100px); --reg-height: 100svh; --full-height: 100vh }
          .max-w-\[900px\] { max-width: ${size}px; min-width: ${size - 0.5}px; min-height: ${size - 100}px; }
          .full { height: 100vh }`,
        '<article id="t" class="max-w-[900px] full"></article>',
      );
      for (const prop of ['max-width', 'min-width', 'min-height']) {
        expect(on(prop)).toMatchObject({ kind: 'untokenized', tokens: [] });
      }
      expect(JSON.stringify(findings.filter((f) => f.prop !== 'height'))).not.toMatch(/--(fd-docs|panel|reg|full)-height/);
      // The same words are the same value at every window size.
      expect(on('height')?.tokens).toEqual(['--full-height']);
    });
  });

  describe('answers that must not go stale', () => {
    it('when the app changes its own theme', async () => {
      const light = await inspect('.t { color: #141414 }', '<div id="t" class="t"></div>', '#t', 'class="js dark"');
      expect(light.on('color')).toMatchObject({ kind: 'variant-locked', variants: { active: 'dark' } });
      await page.evaluate(() => document.documentElement.classList.remove('dark'));
      const finding = (await again()).on('color');
      expect(finding).toMatchObject({ kind: 'variant-locked', variants: { active: 'base' } });
      expect(finding?.message).toContain('is --text-primary at base only.');
    });

    it('when a token is overridden in a style attribute, before or after', async () => {
      const { on } = await inspect(
        '.t { padding: 20px }',
        '<div id="other" class="t"></div><div style="--space-100: 20px"><div id="t" class="t"></div></div>',
      );
      expect((await again('#other')).on('padding')?.tokens).toEqual([]);
      expect(on('padding')?.tokens).toEqual(['--space-100']);
      await page.evaluate(() => document.documentElement.style.setProperty('--space-200', '20px'));
      expect((await again('#other')).on('padding')?.tokens).toEqual(['--space-200']);
    });

    it('when a shadow root overrides a token the document declares', async () => {
      await inspect(':root { --gap-fixed: 3px } .t { padding: 20px }', '<div id="t" class="t"></div><div id="host"></div>');
      const tokens = await page.evaluate(() => {
        const root = document.querySelector('#host')!.attachShadow({ mode: 'open' });
        root.innerHTML = '<style>:host { --gap-fixed: 20px } p { padding: 20px }</style><p></p>';
        window.__xray!.refresh();
        window.__xray!.inspect(document.querySelector('#t')!);
        return window.__xray!.inspect(root.querySelector('p')!).findings.map((f) => f.tokens);
      });
      expect(tokens).toEqual([['--gap-fixed']]);
    });

    it('when the root font size changes under a rem token', async () => {
      const { on } = await inspect(':root { --space-rem: 2rem } .t { padding: 32px; font-size: 14px }', '<div id="t" class="t"></div>');
      expect(on('padding')?.tokens).toEqual(['--space-rem']);
      await page.evaluate(() => document.documentElement.style.setProperty('font-size', '10px'));
      expect((await again()).on('padding')?.tokens).toEqual([]);
    });

    it('when two elements read an em token at different font sizes', async () => {
      const { on } = await inspect(
        ':root { --space-em: 1em } .t { padding: 20px; font-size: 20px } .u { padding: 30px; font-size: 30px }',
        '<div id="t" class="t"></div><div id="u" class="u"></div>',
      );
      expect(on('padding')?.tokens).toEqual(['--space-em']);
      expect((await again('#u')).on('padding')?.tokens).toEqual(['--space-em']);
    });
  });

  it('puts an ancestor back exactly, whatever it was carrying', async () => {
    // Re-applying the variant is not the same as undoing the swap: it moves the class to
    // the end of the list and blanks the value of an attribute matched by presence alone.
    await inspect(
      `:root { --a-background: #fff; --b-background: #eee; --c-background: #ddd }
       :root[data-night] { --a-background: #000; --b-background: #111; --c-background: #222 }
       .t { background-color: #000; color: #f0f0f0 }`,
      '<div id="t" class="t"></div>',
      '#t',
      'class="dark js" data-night="since 9pm"',
    );
    const attributes = await page.evaluate(() => {
      const html = document.documentElement;
      return [html.getAttribute('class'), html.getAttribute('data-night')];
    });
    expect(attributes).toEqual(['dark js', 'since 9pm']);
  });

  /**
   * The model of the cascade, checked against the browser's own.
   *
   * Whatever rule xray thinks won, an ordinary length or colour in it has to be what the
   * element computes to. Before nested rules and `:not()` were read properly, about one
   * finding in eleven on this page named a rule that was not in force.
   *
   * The second page is the ways a declaration can lose that were once not known about: to a
   * `var()` in a shorthand, to a logical property, and to `!important` in a layer.
   */
  const LOSERS = `<style>${TOKENS}
    .short { background-color: #fff; outline: 1px solid #ddd; text-decoration-color: #ddd } p.short { background: var(--text-primary); outline: 2px solid var(--text-primary); text-decoration: underline var(--text-primary) }
    .logical { padding: 8px; margin: 8px; border-radius: 4px } p.logical { padding-inline: 16px; margin-block-end: var(--space-200); border-start-start-radius: 2px }
    .rtl { direction: rtl; padding-inline-start: 16px } .rtl.rtl { padding-right: 8px } .vertical { writing-mode: vertical-rl; padding-block-start: 16px; padding-left: 8px }
    @layer base, utilities; @layer base { .layered { padding: 16px !important; color: #141414 !important } }
    @layer utilities { .layered { padding: 4px !important } } p.layered { padding: 8px !important; color: #dddddd !important }
    </style>` + '<p class="short"></p><p class="logical"></p><p class="rtl"></p><p class="vertical"></p><p class="layered"></p>'.repeat(3);

  it.each([
    ['an application', buildFixture({ rows: 20 }), 500],
    ['every way to lose', LOSERS, 25],
  ])('never names a winning declaration the browser disagrees with: %s', async (_, html, least) => {
    page = await openPage(browser, html);
    const { checked, wrong } = await page.evaluate(() => {
      const wrong: string[] = [];
      let checked = 0;
      for (const el of document.querySelectorAll('html, body, body *')) {
        for (const { prop, specified, computed } of window.__xray!.inspect(el).findings) {
          const value = specified?.value ?? '';
          if (!/^([\d.]+px|rgb\([^)]*\))$/.test(value) || /^(width|height)/.test(prop)) continue;
          checked++;
          if (value !== computed) wrong.push(`${el.tagName}.${el.className} ${prop}: ${value}, not ${computed} (${specified?.selector})`);
        }
      }
      return { checked, wrong };
    });
    expect(wrong).toEqual([]);
    expect(checked).toBeGreaterThan(least);
  }, 30_000);
});
