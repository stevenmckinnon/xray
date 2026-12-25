/**
 * Colours that are the same in every theme on purpose, and those that only look it.
 *
 * A code block is dark in light too, and written in the colours of the dark theme. Nothing
 * about it is broken, and calling it locked is the worst thing xray can do. Each page is
 * judged from both sides, and has to come out the same.
 */
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Finding } from '../src/client/analyse';
import { findChromium, openPage } from './browser';

const chromium = await findChromium();

const LIGHT = '--background: oklch(1 0 0); --foreground: oklch(0.145 0 0); --primary: oklch(0.205 0 0); --primary-foreground: oklch(0.985 0 0); --muted-foreground: oklch(0.556 0 0); --border: oklch(0.922 0 0);';
const DARK = '--background: oklch(0.145 0 0); --foreground: oklch(0.985 0 0); --primary: oklch(0.922 0 0); --primary-foreground: oklch(0.205 0 0); --muted-foreground: oklch(0.708 0 0); --border: oklch(0.3 0 0);';
const PAGE = 'body { background: var(--background); color: var(--foreground) } .btn { background: var(--primary); color: var(--primary-foreground) }';
const SHADCN = `:root { ${LIGHT} } .dark { ${DARK} } ${PAGE}`;
/** Dark to begin with, and light when asked. */
const DARK_FIRST = `:root { ${DARK} } .light { ${LIGHT} } ${PAGE}`;

describe.skipIf(!chromium)('colours that never change, in a real browser', () => {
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

  /** Every colour finding on the page in both themes, by element and property. */
  const judge = async (css: string, body: string, other = 'dark') => {
    await page?.close();
    page = await openPage(browser, `<!doctype html><html><head><style>${css}</style></head><body>${body}</body></html>`);
    const sides: Record<string, Finding>[] = [];
    for (const theme of ['', other]) {
      sides.push(
        await page.evaluate((theme) => {
          document.documentElement.className = theme;
          window.__xray!.refresh();
          // A sweep puts its probes off and shares them, and has to come to the same.
          const swept = window.__xray!.record({ minSeverity: 'ok' }).findings.map((f) => `${f.kind} ${f.prop} ${f.message}`);
          const out: Record<string, Finding> = {};
          for (const el of document.querySelectorAll('[id]')) {
            for (const f of window.__xray!.inspect(el).findings) {
              out[`#${el.id} ${f.prop}`] = f as Finding;
              if (!swept.includes(`${f.kind} ${f.prop} ${f.message}`)) throw new Error(`not in the sweep: ${el.id} ${f.message}`);
            }
          }
          return out;
        }, theme),
      );
    }
    const [base, there] = sides as [Record<string, Finding>, Record<string, Finding>];
    const kinds = (of: Record<string, Finding>) => Object.fromEntries(Object.entries(of).map(([at, f]) => [at, f.kind]));
    expect(kinds(there)).toEqual(kinds(base));
    const locked = Object.keys(base).filter((at) => base[at]!.kind === 'variant-locked');
    return { base, there, locked };
  };

  describe('a surface that is dark in every theme', () => {
    it('has nothing locked on it, or about it', async () => {
      const { base, locked } = await judge(
        `${SHADCN} #code { background: #0a0a0a; color: #fafafa; border: 1px solid oklch(0.3 0 0) } #comment { color: oklch(0.708 0 0) }
         #foot { background: #0a0a0a; color: #a3a3a3; border-top: 1px solid oklch(0.3 0 0) } #link { color: #fafafa }
         #buy { background: #2563eb; color: #fafafa }
         #hero { background: linear-gradient(#123, #312); color: #fafafa } #photo { background: url(x.png); color: #fafafa }`,
        `<pre id="code">x <i id="comment">y</i></pre><footer id="foot">x <a id="link">y</a></footer><button id="buy">Buy</button>
         <h1 id="hero">x</h1><p id="photo">x</p>`,
      );
      expect(locked).toEqual([]);
      expect(base['#code background-color']!.message).toBe('rgb(10, 10, 10) is --background at dark, not at base. If it should follow the theme, use the token.');
    });

    it('so that text on it which is a token at base is no worse than the surface', async () => {
      const { base, there, locked } = await judge(`${SHADCN} #bad { background: #0a0a0a; color: oklch(0.985 0 0) }`, '<p id="bad">x</p>');
      expect(locked).toEqual([]);
      for (const side of [base, there]) {
        expect(side['#bad color']).toMatchObject({
          kind: 'literal',
          severity: 'low',
          tokens: ['--primary-foreground'],
          variants: null,
          message: 'oklch(0.985 0 0) is --primary-foreground at base. The background behind it is hardcoded too, so the two stay together in every theme.',
        });
      }
    });

    const LOCKED = ['#t color'];
    const DARK_TEXT = 'color: #0a0a0a';
    it.each<[string, string, string[], string?]>([
      // The page shows through, so the text is on whatever the theme makes of it.
      ['black at 5%', `background: rgba(0, 0, 0, .05); ${DARK_TEXT}`, LOCKED],
      ['white at 10%', `background: rgba(255, 255, 255, .1); ${DARK_TEXT}`, LOCKED],
      ['blue at 10%', `background: oklch(0.6 0.2 260 / 10%); ${DARK_TEXT}`, LOCKED],
      ['black at 5% as Tailwind 3 writes it', `--tw-bg-opacity: 0.05; background-color: rgb(0 0 0 / var(--tw-bg-opacity)); ${DARK_TEXT}`, LOCKED],
      ['a gradient that fades out', `background: linear-gradient(#fef3c7, transparent); ${DARK_TEXT}`, LOCKED],
      ['a gradient with one see-through stop', `background: linear-gradient(#fef3c7, rgb(255 255 255 / 20%), #fff); ${DARK_TEXT}`, LOCKED],
      ['a gradient that covers a strip', `background: linear-gradient(#fef3c7, #fde68a) no-repeat 0 100% / 100% 2px; ${DARK_TEXT}`, LOCKED],
      ['a picture', `background: url(x.png); ${DARK_TEXT}`, LOCKED],
      ['a solid colour, with opacity', `background: #fde68a; opacity: 0.5; ${DARK_TEXT}`, LOCKED],
      ['a solid colour, blended', `background: #fde68a; mix-blend-mode: multiply; ${DARK_TEXT}`, LOCKED],
      ['a gradient clipped to the text', `background: linear-gradient(#123, #312); -webkit-background-clip: text; background-clip: text; ${DARK_TEXT}`, LOCKED],
      // Nothing does.
      ['a solid colour', `background: #fde68a; ${DARK_TEXT}`, []],
      ['an opaque gradient', `background: linear-gradient(#fef3c7, #fde68a); ${DARK_TEXT}`, []],
      ['a picture over a solid colour', `background: #fde68a url(x.png); ${DARK_TEXT}`, []],
      ['a fading gradient over a solid colour', `background: linear-gradient(red, transparent), #fde68a; ${DARK_TEXT}`, []],
      // The next surface out decides, whichever it is.
      ['a tint in a solid box', `background: rgba(0, 0, 0, .05); ${DARK_TEXT}`, [], 'background: #fde68a'],
      ['a tint in a box that is a token', `background: rgba(0, 0, 0, .05); ${DARK_TEXT}`, LOCKED, 'background: var(--background)'],
      ['a tint in a solid box with opacity', `background: rgba(0, 0, 0, .05); ${DARK_TEXT}`, LOCKED, 'background: #fde68a; opacity: 0.9'],
      ['faded text in a solid box', `opacity: 0.8; ${DARK_TEXT}`, [], 'background: #fde68a'],
      // White on a picture is what text on a picture is.
      ['a tint on a picture, in white', 'background: rgba(0, 0, 0, .05); color: #fafafa', [], 'background: url(x.png)'],
      ['a picture, in white', 'background: url(x.png); color: #fafafa', []],
    ])('is one the page does not show through: %s', async (_, style, expected, box = '') => {
      const { base, there, locked } = await judge(`${SHADCN} #t { ${style} } #box { ${box} }`, '<div id="box"><p id="t">x</p></div>');
      expect(locked).toEqual(expected);
      if (expected.length) {
        expect(base['#t color']!.message).toContain('is --foreground at base only.');
        expect(there['#t color']!.message).toContain('the hardcoded value is wrong here.');
      } else {
        for (const side of [base, there]) {
          expect(side['#t color']!.message).toMatch(
            style.includes('#fafafa')
              ? /at base\. It is on a picture, so there is no telling whether that is wrong in any theme\.$/
              : /at base\. The background behind it is hardcoded too, so the two stay together in every theme\.$/,
          );
        }
      }
    });

    it.each([
      ['an icon', 'background: url(x.png) no-repeat 100% 50%'],
      ['a picture over a token', 'background: var(--background) url(x.png)'],
      ['a tint', 'background: rgba(0, 0, 0, .5)'],
    ])('is not one for white on %s', async (_, background) => {
      expect((await judge(`${SHADCN} #t { ${background}; color: #fafafa }`, '<p id="t">x</p>')).locked).toEqual(LOCKED);
    });

    it('unless the page changes the surface, which leaves the text behind', async () => {
      const css = `${SHADCN} #t { background: #fefce8; color: #0a0a0a } .dark #t { background: #1c1917 }`;
      expect((await judge(css, '<p id="t">x</p>')).locked).toEqual(['#t color']);
    });
  });

  it('a card in the colours of the base theme is locked in all of them, seen from either side', async () => {
    const { base, there, locked } = await judge(
      `${SHADCN} #card { background: #fff; color: #0a0a0a; border: 1px solid oklch(0.922 0 0) } #in { color: #0a0a0a }`,
      '<div id="card">x <b id="in">y</b></div>',
    );
    expect(locked).toEqual(['#card background-color', '#card border-color', '#card color', '#in color']);
    expect(base['#card background-color']!.message).toBe('rgb(255, 255, 255) is --background at base only. That token changes with dark: hardcoding it breaks dark.');
    expect(there['#card background-color']!.message).toMatch(/^rgb\(255, 255, 255\) is --background at base\. This is dark, where --background is .*: the hardcoded value is wrong here\.$/);
  });

  it('a colour of the base theme on a surface that follows the theme is locked by itself', async () => {
    const { locked } = await judge(`${SHADCN} #a { color: #0a0a0a } .panel { background: var(--background) } #b { color: #737373 }`, '<p id="a">x</p><div class="panel"><p id="b">x</p></div>');
    expect(locked).toEqual(['#a color', '#b color']);
  });

  it('is the same the other way round, for an app that is dark first', async () => {
    const { base, locked } = await judge(
      `${DARK_FIRST} #dark { background: #0a0a0a; color: #fafafa; border: 1px solid oklch(0.3 0 0) } #light { background: #fff; color: #0a0a0a; border: 1px solid oklch(0.922 0 0) }`,
      '<div id="dark">x</div><div id="light">x</div>',
      'light',
    );
    expect(locked).toEqual(['#dark background-color', '#dark border-color', '#dark color']);
    expect(base['#light background-color']!.message).toContain('is --background at light, not at base.');
  });

  it('says a light one is locked from a theme that is neither', async () => {
    const css = `:root { ${LIGHT} } .dark { ${DARK} } .dim { ${DARK.replace('0.145', '0.25')} } ${PAGE}`;
    const { there, locked } = await judge(`${css} #a { background: #fff } #b { background: #0a0a0a }`, '<p id="a"></p><p id="b"></p>', 'dim');
    expect(locked).toEqual(['#a background-color']);
    expect(there['#b background-color']!.message).toContain('is --background at dark, not at base.');
  });

  describe('text that cannot be read in some theme', () => {
    const at = async (css: string, body: string) => {
      const { base, there, locked } = await judge(`${SHADCN.replace('--primary-foreground: oklch(0.985 0 0)', '--primary-foreground: oklch(0.97 0 0)')} ${css}`, body);
      for (const key of locked) expect(there[key]!.message).toBe(base[key]!.message);
      return { locked, message: locked[0] && base[locked[0]]!.message, variants: locked[0] ? base[locked[0]]!.variants : null };
    };

    it('is a real break of a hardcoded background', async () => {
      const { locked, message, variants } = await at('#t { background: #0a0a0a }', '<div id="t"><p>x</p></div>');
      expect(locked).toEqual(['#t background-color']);
      expect(message).toMatch(/^rgb\(10, 10, 10\) is --background at dark, not at base\. At base the text on it is --foreground, .*, and cannot be read\.$/);
      expect(variants).toMatchObject({ axis: 'dark', wrongIn: ['base'] });
    });

    it('and of a hardcoded colour', async () => {
      const { locked, message } = await at('#t { color: #fafafa }', '<p id="t">x</p>');
      expect(locked).toEqual(['#t color']);
      expect(message).toMatch(/^rgb\(250, 250, 250\) is --foreground at dark, not at base\. At base the background behind it is --background, .*, and it cannot be read\.$/);
    });

    it.each([
      ['a paragraph', '<p id="t">x</p>', true],
      ['a textarea', '<textarea id="t">x</textarea>', true],
      ['an input', '<input id="t" value="x">', true],
      ['a button that is an input', '<input id="t" type="button" value="x">', true],
      ['a select', '<select id="t"><option>x</option></select>', true],
      ['an empty input', '<input id="t">', false],
      ['a checkbox', '<input id="t" type="checkbox" value="x">', false],
      ['a select with nothing chosen', '<select id="t"></select>', false],
    ])('in %s', async (_, body, isLocked) => {
      expect((await at('#t { color: #fafafa; background: var(--background) }', body)).locked).toEqual(isLocked ? ['#t color'] : []);
      expect((await at('#t { color: var(--foreground); background: #0a0a0a }', body)).locked).toEqual(isLocked ? ['#t background-color'] : []);
    });

    it.each([
      ['the text has a colour of its own', '#t { background: #0a0a0a; color: #eee }', '<p id="t">x</p>'],
      ['the text is a token that shows', '#t { background: #0a0a0a; color: var(--muted-foreground) }', '<p id="t">x</p>'],
      ['there is no text', '#t { background: #0a0a0a }', '<p id="t"></p>'],
      ['it is only shown in dark', '#t { background: #0a0a0a; display: none } .dark #t { display: block }', '<p id="t">x</p>'],
      ['the page has other text for it', '#t { background: #0a0a0a } #t p { color: var(--foreground) } html:not(.dark) #t p { color: #eee }', '<div id="t"><p>x</p></div>'],
      ['it is over something else', '#t { background: #0a0a0a } #t p { position: absolute }', '<div id="t"><p>x</p></div>'],
      ['half the token is used', '#t { background: #0a0a0a; color: color-mix(in srgb, var(--foreground) 50%, white) }', '<p id="t">x</p>'],
      ['the text on it is on something', '#t { color: #fafafa } b { background: #2563eb }', '<p id="t"><b>x</b></p>'],
    ])('but not where %s', async (_, css, body) => {
      expect((await at(css, body)).locked.filter((at) => at.startsWith('#t'))).toEqual([]);
    });
  });

  it('judges themes of which neither is the base as it always did', async () => {
    const css = `[data-theme=day] { ${LIGHT} } [data-theme=night] { ${DARK} } ${PAGE} #t { background: #0a0a0a; color: #fafafa; border: 1px solid oklch(0.3 0 0) }`;
    page = await openPage(browser, `<!doctype html><html data-theme="night"><head><style>${css}</style></head><body><p id="t">x</p></body></html>`);
    const kinds = await page.evaluate(() => window.__xray!.inspect(document.querySelector('#t')!).findings.filter((f) => /color/.test(f.prop)).map((f) => [f.prop, f.kind]));
    expect(Object.fromEntries(kinds)).toEqual({ 'background-color': 'variant-locked', color: 'variant-locked', 'border-color': 'variant-locked' });
  });

  describe('with the system deciding the theme', () => {
    const DARK_QUERY = '(prefers-color-scheme: dark)';
    const media = (query = DARK_QUERY) => `:root { ${LIGHT} } @media ${query} { :root { ${DARK} } } ${PAGE}`;
    const PARTS = `#code { background: #0a0a0a; color: #fafafa; border: 1px solid oklch(0.3 0 0) } #card { background: #fff; color: #0a0a0a; border: 1px solid oklch(0.922 0 0) }`;
    const BODY = '<pre id="code">x</pre><div id="card">x</div>';
    const CARD = ['#card background-color', '#card border-color', '#card color'];
    const CODE = ['#code background-color', '#code border-color', '#code color'];

    /** What is locked under each setting, with the page as `attrs` has it, and every message. */
    const under = async (css: string, body: string, attrs = '') => {
      const out: { locked: string[]; messages: Record<string, string>; axes: string[] }[] = [];
      for (const colorScheme of ['light', 'dark'] as const) {
        page = await openPage(browser, `<!doctype html><html ${attrs}><head><style>${css}</style></head><body>${body}</body></html>`, [], { colorScheme });
        out.push(
          await page.evaluate(() => {
            const all = [...document.querySelectorAll('[id]')].flatMap((el) =>
              window.__xray!.inspect(el).findings.filter((f) => /color/.test(f.prop)).map((f) => [`#${el.id} ${f.prop}`, f] as const),
            );
            const swept = window.__xray!.record({ minSeverity: 'ok' }).findings.map((f) => f.message);
            for (const [at, f] of all) if (!swept.includes(f.message)) throw new Error(`not in the sweep: ${at} ${f.message}`);
            return {
              locked: all.filter(([, f]) => f.kind === 'variant-locked').map(([at]) => at).sort(),
              messages: Object.fromEntries(all.map(([at, f]) => [at, f.message])),
              axes: window.__xray!.diagnose().axes.map((a) => `${a.name}: ${a.variants}`),
            };
          }),
        );
        await page.close();
      }
      return out as [(typeof out)[0], (typeof out)[0]];
    };

    it.each([
      ['an override for dark', media(), CARD],
      ['an override for not light', media('not all and (prefers-color-scheme: light)'), CARD],
      ['an override for dark in a list', media(`print, ${DARK_QUERY} and (min-width: 1px)`), CARD],
      ['an override for light', `:root { ${DARK} } @media (prefers-color-scheme: light) { :root { ${LIGHT} } } ${PAGE}`, CODE],
      ['an override for not dark', `:root { ${DARK} } @media not all and ${DARK_QUERY} { :root { ${LIGHT} } } ${PAGE}`, CODE],
      ['a default repeated for light', `:root { ${LIGHT} } @media (prefers-color-scheme: light) { :root { ${LIGHT} } } @media ${DARK_QUERY} { :root { ${DARK} } } ${PAGE}`, CARD],
      ['one token that goes the other way', `${media()} :root { --notice: #300 } @media (prefers-color-scheme: light) { :root { --notice: #fee } }`, CARD],
      ['light-dark()', `:root { color-scheme: light dark; --background: light-dark(#fff, #0a0a0a); --foreground: light-dark(#0a0a0a, #fafafa); --border: light-dark(oklch(0.922 0 0), oklch(0.3 0 0)) } ${PAGE}`, CARD],
      ['light-dark() on a page that is dark unless asked', `:root { color-scheme: dark; --background: light-dark(#fff, #0a0a0a); --foreground: light-dark(#0a0a0a, #fafafa); --border: light-dark(oklch(0.922 0 0), oklch(0.3 0 0)) } @media (prefers-color-scheme: light) { :root { color-scheme: light } } ${PAGE}`, CODE],
    ])('takes for the base what is written without a condition: %s', async (_, css, expected) => {
      const [light, dark] = await under(`${css} ${PARTS}`, BODY);
      expect(light.locked).toEqual(expected);
      expect(dark.locked).toEqual(expected);
      expect(light.axes).toEqual(['scheme: light,dark']);
      expect(dark.axes).toEqual(light.axes);
    });

    it('has none where each scheme is only ever written under its own', async () => {
      const css = `@media (prefers-color-scheme: light) { :root { ${LIGHT} } } @media ${DARK_QUERY} { :root { ${DARK} } } ${PAGE} ${PARTS}`;
      const [light, dark] = await under(css, BODY);
      expect(light.locked).toEqual(expect.arrayContaining(CARD));
      expect(dark.locked).toEqual(expect.arrayContaining(CODE));
    });

    it('says light and dark, and not base', async () => {
      const css = `${media().replace('--primary-foreground: oklch(0.985 0 0)', '--primary-foreground: oklch(0.97 0 0)')} ${PARTS} #tip { background: #0a0a0a } #ink { color: #fafafa } #fixed { background: #2563eb; color: #0a0a0a }`;
      const [light, dark] = await under(css, `${BODY}<p id="tip">x</p><p id="ink">x</p><p id="fixed">x</p>`);
      expect(light.locked).toEqual([...CARD, '#ink color', '#tip background-color']);
      expect(dark.locked).toEqual(light.locked);
      expect(light.messages['#card background-color']).toBe('rgb(255, 255, 255) is --background at light only. That token changes with scheme: hardcoding it breaks dark.');
      expect(dark.messages['#card background-color']).toMatch(/^rgb\(255, 255, 255\) is --background at light\. This is dark, where --background is .*: the hardcoded value is wrong here\.$/);
      for (const { messages } of [light, dark]) {
        expect(messages['#code background-color']).toBe('rgb(10, 10, 10) is --background at dark, not at light. If it should follow the theme, use the token.');
        expect(messages['#fixed color']).toBe('rgb(10, 10, 10) is --foreground at light. The background behind it is hardcoded too, so the two stay together in every theme.');
        expect(messages['#tip background-color']).toMatch(/^rgb\(10, 10, 10\) is --background at dark, not at light\. At light the text on it is --foreground, .*, and cannot be read\.$/);
        expect(messages['#ink color']).toMatch(/^rgb\(250, 250, 250\) is --foreground at dark, not at light\. At light the background behind it is --background, .*, and it cannot be read\.$/);
      }
    });

    it('does not claim text cannot be read where the other scheme hides it', async () => {
      const css = `${media()} #tip { background: #0a0a0a } @media (prefers-color-scheme: light) { #tip { display: none } }`;
      for (const { locked } of await under(css, '<p id="tip">x</p>')) expect(locked).toEqual([]);
    });

    it('lets the page show through a tint, and not through a solid colour', async () => {
      const css = `${media()} #t, #s { background: rgba(0, 0, 0, .05); color: #0a0a0a } #s { background: #fde68a }`;
      for (const { locked } of await under(css, '<p id="t">x</p><p id="s">x</p>')) expect(locked).toEqual(['#t color']);
    });

    it('leaves the text behind where the scheme changes a hardcoded surface', async () => {
      const css = `${media()} #t { background: #fefce8; color: #0a0a0a } @media ${DARK_QUERY} { #t { background: #1c1917 } }`;
      for (const { locked } of await under(css, '<p id="t">x</p>')) expect(locked).toEqual(['#t color']);
    });

    describe('beside another axis', () => {
      const SYSTEM = `:root, .light { ${LIGHT} } .dark { ${DARK} } @media ${DARK_QUERY} { :root:not(.light) { ${DARK} } } ${PAGE}`;

      it.each(['', 'class="light"', 'class="dark"'])('a class that overrules the system: %s', async (attrs) => {
        const [light, dark] = await under(`${SYSTEM} ${PARTS}`, BODY, attrs);
        expect(light.axes).toEqual(['dark|light: base,dark,light']);
        expect(dark.axes).toEqual(light.axes);
        expect(light.locked).toEqual(CARD);
        expect(dark.locked).toEqual(CARD);
        expect(dark.messages['#code background-color']).toMatch(/not at (?:base|light)\. If it should follow/);
      });

      it.each(['', 'class="contrast"'])('a contrast setting that changes the same tokens: %s', async (attrs) => {
        const css = `:root { ${LIGHT} } @media ${DARK_QUERY} { :root { ${DARK} } }
          html.contrast { --background: oklch(0 0 0); --foreground: oklch(0.99 0.01 100); --border: oklch(0.5 0 0) } ${PAGE} ${PARTS}`;
        const [light, dark] = await under(css, BODY, attrs);
        expect(light.axes.sort()).toEqual(['contrast: base,contrast', 'scheme: light,dark']);
        for (const { locked } of [light, dark]) expect(locked.filter((at) => at.startsWith('#code'))).toEqual([]);
        expect(light.locked).toEqual(CARD);
        if (!attrs) expect(dark.locked).toEqual(CARD);
      });

      it('a density with no base, whose lengths are judged as they were', async () => {
        const density = '[data-density=high] { --space-100: 4px; --space-200: 8px; --radius-100: 2px } [data-density=low] { --space-100: 8px; --space-200: 16px; --radius-100: 4px }';
        const css = `${media()} ${density} ${PARTS} #card { padding: 8px }`;
        for (const { locked, axes } of await under(css, BODY, 'data-density="low"')) {
          expect(axes.sort()).toEqual(['density: high,low', 'scheme: light,dark']);
          expect(locked).toEqual(CARD);
        }
      });
    });
  });
});
