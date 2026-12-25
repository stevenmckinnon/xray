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
         #buy { background: #2563eb; color: #fafafa } #modal { background: rgba(0, 0, 0, .5); color: #fafafa }
         #hero { background: linear-gradient(#123, #312); color: #fafafa } #photo { background: url(x.png); color: #fafafa }`,
        `<pre id="code">x <i id="comment">y</i></pre><footer id="foot">x <a id="link">y</a></footer><button id="buy">Buy</button>
         <div id="modal">x</div><h1 id="hero">x</h1><p id="photo">x</p>`,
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
});
