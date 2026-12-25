/**
 * A hardcoded colour gets the same verdict whichever variant the page is showing.
 *
 * `background: #f5f5f5` that is `--muted` in light is wrong in dark, and saying so only while
 * the page is in light leaves whoever works in dark with "nothing to fix". So each page here
 * is judged from every side, and what is locked has to be the same set. Where it is not, the
 * test says which declaration and why.
 */
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Finding } from '../src/client/analyse';
import { findChromium, openPage } from './browser';

const chromium = await findChromium();

const LIGHT = '--background: #fff; --foreground: #111; --muted: #f5f5f5; --muted-foreground: #666; --card: #fafafa; --border: #ddd;';
const DARK = '--background: #111; --foreground: #eee; --muted: #222; --muted-foreground: #aaa; --card: #181818; --border: #333;';
const PAGE = 'body { background: var(--background); color: var(--foreground) }';
const THEME = `:root { ${LIGHT} } .dark { ${DARK} } ${PAGE}`;

describe.skipIf(!chromium)('the other variants of a page, in a real browser', () => {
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

  const open = async (css: string, body: string, attrs = '', options: { colorScheme?: 'light' | 'dark' } = {}) => {
    page = await openPage(browser, `<!doctype html><html ${attrs}><head><style>${css}</style></head><body>${body}</body></html>`, [], options);
  };
  const find = (prop = 'background-color', selector = '#t'): Promise<Finding> =>
    page.evaluate(
      ([prop, selector]) => {
        window.__xray!.refresh();
        return window.__xray!.inspect(document.querySelector(selector!)!).findings.find((f) => f.prop === prop)! as Finding;
      },
      [prop, selector],
    );
  const setRoot = (name: string, value: string) =>
    page.evaluate(([name, value]) => (value ? document.documentElement.setAttribute(name!, value) : document.documentElement.removeAttribute(name!)), [name, value]);
  /** Everything reported as locked on the page as it stands, by element and property. */
  const locked = (): Promise<string[]> =>
    page.evaluate(() => {
      window.__xray!.refresh();
      return [...document.querySelectorAll('[id]')].flatMap((el) =>
        window.__xray!.inspect(el).findings.filter((f) => f.kind === 'variant-locked').map((f) => `#${el.id} ${f.prop}`),
      );
    });

  it.each([
    ['through another', '--card: var(--grey-100)', '--card: var(--grey-900)', '#f5f5f5'],
    ['through one that moves', '--grey: #f5f5f5; --card: var(--grey)', '--grey: #222', '#f5f5f5'],
    ['by working it out', '--card: color-mix(in srgb, #fff 80%, #000)', '--card: #222', '#ccc'],
    ['by registration', '--unused: 0', '--card: #222', '#f5f5f5'],
  ])('knows what a token comes to there when it gets its value %s', async (how, light, dark, value) => {
    const registered = how === 'by registration' ? '@property --card { syntax: "<color>"; inherits: true; initial-value: #f5f5f5 }' : '';
    await open(
      `${registered} :root { --grey-100: #f5f5f5; --grey-900: #222; --background: #fff; --border: #ddd; --ring: #bbb; ${light} } .dark { --background: #111; --border: #333; --ring: #444; ${dark} } #t { background: ${value} }`,
      '<div id="t">x</div>',
    );
    for (const theme of ['', 'dark']) {
      await setRoot('class', theme);
      expect(await find(), theme).toMatchObject({ kind: 'variant-locked', tokens: expect.arrayContaining(['--card']), variants: { wrongIn: ['dark'] } });
    }
  });

  it('says what is wrong with a light value on a dark page', async () => {
    await open(`${THEME} #t { background: #f5f5f5 }`, '<div id="t">x</div>', 'class="dark"');
    const finding = await find();
    expect(finding).toMatchObject({
      kind: 'variant-locked',
      severity: 'high',
      tokens: ['--muted'],
      nearest: null,
      message: 'rgb(245, 245, 245) is --muted at base. This is dark, where --muted is rgb(34, 34, 34): the hardcoded value is wrong here.',
      variants: { active: 'dark', wrongIn: ['dark'] },
    });
    expect(finding.variants!.values).toMatchObject([
      { label: 'base', value: 'rgb(245, 245, 245)', wrong: false, active: false },
      { label: 'dark', value: 'rgb(34, 34, 34)', wrong: true, active: true },
    ]);

    await setRoot('class', '');
    expect(await find()).toMatchObject({ kind: 'variant-locked', variants: { active: 'base', wrongIn: ['dark'] } });
    expect((await find()).message).toContain('is --muted at base only.');
  });

  it('and with a dark value on a light one', async () => {
    await open(`${THEME} #t { background: #222; border: 1px solid #333; color: #aaa }`, '<div id="t">x</div>');
    for (const [prop, token] of [['background-color', '--muted'], ['border-color', '--border'], ['color', '--muted-foreground']] as const) {
      expect(await find(prop)).toMatchObject({ kind: 'variant-locked', tokens: [token], variants: { active: 'base', wrongIn: ['base'] } });
    }
  });

  const card = `${THEME.replaceAll('--card: #fafafa', '--card: #fff')}`;
  const TW = ':root { --white: #fff; --zinc-50: #fafafa }';
  it.each<[string, string, string, string[]]>([
    [
      'names of every kind',
      `${THEME} #a { background: #f5f5f5 } #b { background: #fafafa } #c { border: 1px solid #ddd } #d { color: #666 } #e { fill: #666 } #f { background: #181818 } #g { color: #ddd } #h { background: #666 }`,
      'abcdefgh',
      ['#a background-color', '#b background-color', '#c border-color', '#d color', '#e fill', '#f background-color'],
    ],
    // Black text on a dark page, and a white panel. The tokens of dark hold both colours too.
    ['colours that are something else on the other side', `${card.replace('#eee', '#fff')} #a { color: #111 } #b { background: #fff } `, 'ab', ['#a color', '#b background-color']],
    ['a palette that holds the colour throughout', `${THEME} ${TW} #a { background: #fff } #b { background: #fafafa } #c { color: #fff } #d { border: 1px solid #fff }`, 'abcd', ['#a background-color', '#b background-color']],
    ['rgba, names and shorthands', `${THEME} #a { color: #fff } #b { background: rgba(255, 255, 255, .5) } #c { background: white } #d { background-color: #FFF } #e { background: transparent } #f { border-top: 1px solid #ddd }`, 'abcdef', ['#c background-color', '#d background-color', '#f border-top-color']],
    [
      'rules for one side',
      `${THEME} #a { background: #fff } .dark #a { background: #123 } #b { background: #fff } @media (max-width: 1px) { .dark #b { background: #000 } } #c { color: #111 } #d { background: #fff } .dark #d:hover { background: #000 }`,
      'abcd',
      ['#b background-color', '#c color', '#d background-color'],
    ],
    [
      'rules for each side',
      `:root:not(.dark) { ${LIGHT} } .dark { ${DARK} } ${PAGE} #a { background: #fff } :root:not(.dark) #b { background: #fff } .dark #b { background: #345 } #c { color: #111 } html:not(.dark) #c { color: #111 } .dark #c { color: #eee }`,
      'abc',
      ['#a background-color'],
    ],
    [
      'a rule that uses the token on one side',
      `${THEME} #a { background: #fff } .dark #a { background: var(--card) } .dark #d { --background: #fff } #d { background: #fff } #e { background: #f5f5f5 } .dark #e { background: #ccc }`,
      'ade',
      [],
    ],
    [
      'a part of the page that keeps its colours',
      `${THEME} .promo, .dark .promo { --background: #fff; --foreground: #111 } #b { background: #fff } #a { background: #fff }`,
      '',
      ['#b background-color'],
    ],
    ['channels', `:root { --background: 0 0% 100%; --foreground: 0 0% 7%; --card: 0 0% 98% } .dark { --background: 0 0% 7%; --foreground: 0 0% 93%; --card: 0 0% 10% } body { background: hsl(var(--background)); color: hsl(var(--foreground)) } #a { background: #fff } #b { color: #121212 } #c { background: hsl(0 0% 98%) } .x { color: hsl(var(--card)) }`, 'abc', ['#a background-color', '#b color', '#c background-color']],
  ])('finds the same things locked from both sides: %s', async (_, css, ids, expected) => {
    const body = ids ? [...ids].map((id) => `<p id="${id}">${id}</p>`).join('') : '<div class="promo"><p id="a">a</p></div><p id="b">b</p>';
    await open(css, body);
    expect(await locked()).toEqual(expected);
    await setRoot('class', 'dark');
    expect(await locked()).toEqual(expected);
  });

  describe('a colour that belongs to both sides', () => {
    // `#111` is the text of light and the background of dark.
    it('is not locked in the one where it could be either', async () => {
      await open(`${THEME} #t { background: #111; color: #fff } #u { background: #111 }`, '<button id="t">Buy</button><p id="u"></p>');
      for (const selector of ['#t', '#u']) {
        const finding = await find('background-color', selector);
        expect(finding).toMatchObject({ kind: 'literal', severity: 'low', variants: null });
        expect(finding.message).toContain('is exactly --foreground, though no token here is named for this property. It is --background at dark. This is base, where --background is rgb(255, 255, 255).');
      }
      await setRoot('class', 'dark');
      expect(await find()).toMatchObject({ kind: 'variant-locked', tokens: ['--background'] });
    });

    // White with black text can be read in dark, and is what an inverted button there looks like.
    it('nor is a panel that holds its own on a theme with the same two colours swapped', async () => {
      await open(`${THEME.replace('--foreground: #eee', '--foreground: #fff')} #t { background: #fff; color: #111 }`, '<p id="t">x</p>');
      expect(await locked()).toEqual(['#t background-color', '#t color']);
      await setRoot('class', 'dark');
      expect(await locked()).toEqual([]);
      expect((await find()).message).toContain('It is --background at base. This is dark, where --background is rgb(17, 17, 17).');
    });

    it('is, where text cannot be read for it', async () => {
      const inside = (html: string) => `<div id="t">${html}</div>`;
      const css = `${THEME.replace('--foreground: #eee', '--foreground: #fff')} #t { background: #fff } .on { color: #111 } .btn { background: #a11; color: #fff }`;
      for (const [html, isLocked] of [
        ['Text', true],
        ['<p>Text</p>', true],
        ['', false],
        ['<p class="on">Text</p>', false],
        ['<button class="btn">Text</button>', false],
        ['<p style="display: none">Text</p>', false],
        ['<p style="position: absolute">Text</p>', false],
      ] as const) {
        await open(css, inside(html), 'class="dark"');
        expect((await find()).kind, html).toBe(isLocked ? 'variant-locked' : 'literal');
        await page.close();
      }
    });
  });

  describe('white text, which is on buttons of every theme', () => {
    const WHITE = THEME.replace('--background: #fff', '--background: #fefdf5').replace('--foreground: #eee', '--foreground: #fff');
    it.each([
      ['on a coloured button', '#t { background: #2563eb; color: #fff }', '<button id="t">Buy</button>', false],
      ['in one', 'b { background: #2563eb } #t { color: #fff }', '<b><i id="t">Buy</i></b>', false],
      ['on a token that stays', ':root { --brand: #2563eb } #t { background: var(--brand); color: #fff }', '<button id="t">Buy</button>', false],
      ['on amber', '#t { background: #f59e0b; color: #fff }', '<button id="t">Buy</button>', false],
      ['on a picture', '#t { background: linear-gradient(red, blue); color: #fff }', '<p id="t">Buy</p>', false],
      ['over something', '#t { position: absolute; color: #fff }', '<p id="t">Buy</p>', false],
      ['around coloured buttons', '#t { color: #fff } b { background: #2563eb }', '<p id="t"><b>Buy</b></p>', false],
      ['on the page', '#t { color: #fff }', '<p id="t">Buy</p>', true],
      ['on a surface hardcoded for dark', '#t { background: #181818; color: #fff }', '<p id="t">Buy</p>', true],
    ])('%s', async (_, css, body, isLocked) => {
      await open(`${WHITE} ${css}`, body);
      const finding = await find('color');
      expect(finding.kind).toBe(isLocked ? 'variant-locked' : 'untokenized');
      if (!isLocked) expect(finding.message).toContain('It is --foreground at dark. This is base, where --foreground is rgb(17, 17, 17).');
    });

    it('on a button that is still on its way to being blue', async () => {
      await open(`${WHITE} #t { background: #fff; color: #fff; transition: background-color 60s linear } #t.on { background: #2563eb }`, '<button id="t">Buy</button>');
      expect((await find('color')).kind).toBe('variant-locked');
      await page.evaluate(() => {
        const button = document.querySelector('#t')!;
        getComputedStyle(button).backgroundColor;
        button.className = 'on';
      });
      expect((await find('color')).kind).toBe('untokenized');
    });
  });

  it('takes a colour for the token whose name fits, and needs every one that might be to have moved', async () => {
    const css = ':root { --one: #2255ee; --two: #2255ee; --x: #100; --y: #200 } .dark { --one: #88aaff; --x: #300; --y: #400 } #t { background: #2255ee }';
    await open(css, '<p id="t">x</p>', 'class="dark"');
    expect(await find()).toMatchObject({ kind: 'literal', tokens: ['--two'] });
    await page.close();
    await open(css.replace('.dark {', '.dark { --two: #99bbff;'), '<p id="t">x</p>', 'class="dark"');
    expect(await find()).toMatchObject({ kind: 'variant-locked', tokens: ['--one', '--two'] });
  });

  describe('more than two variants', () => {
    const three = `:root { ${LIGHT} } [data-theme='dim'] { ${LIGHT.replace('#fafafa', '#334')} --card: #334; --background: #223 } [data-theme='dark'] { ${DARK} } #t { background: #f5f5f5 }`;
    it('names each one it is right in', async () => {
      await open(three, '<p id="t">x</p>', 'data-theme="dark"');
      const finding = await find();
      expect(finding).toMatchObject({ kind: 'variant-locked', variants: { active: 'dark', wrongIn: ['dark'] } });
      expect(finding.message).toContain('is --muted at base and dim. This is dark, where --muted is rgb(34, 34, 34)');
    });

    it('and each one it is wrong in', async () => {
      await open(three.replace(LIGHT.replace('#fafafa', '#334'), '--muted: #445;'), '<p id="t">x</p>');
      const seen: Record<string, string[]> = {};
      for (const theme of ['', 'dim', 'dark']) {
        await setRoot('data-theme', theme);
        const finding = await find();
        expect(finding.kind).toBe('variant-locked');
        seen[finding.variants!.active!] = finding.variants!.wrongIn;
      }
      expect(seen).toEqual({ base: ['dark', 'dim'], dim: ['dark', 'dim'], dark: ['dark', 'dim'] });
    });

    it('looks along every axis', async () => {
      await open(
        `${THEME} [data-density='high'] { --space-1: 4px; --space-2: 8px; --space-3: 12px } [data-density='low'] { --space-1: 8px; --space-2: 16px; --space-3: 24px } #t { background: #f5f5f5; color: #666 }`,
        '<p id="t">x</p>',
        'data-density="high"',
      );
      for (const theme of ['', 'dark']) {
        for (const density of ['high', 'low']) {
          await setRoot('class', theme);
          await setRoot('data-density', density);
          expect(await locked()).toEqual(['#t background-color', '#t color']);
          expect((await find()).variants).toMatchObject({ axis: 'dark', wrongIn: ['dark'] });
        }
      }
    });
  });

  it('works on an axis that was configured', async () => {
    const two = `.sun { --muted: #f5f5f5 } .moon { --muted: #222 } #t { background: #f5f5f5 }`;
    await open(two, '<p id="t">x</p>', 'class="moon"');
    expect((await find()).kind).toBe('untokenized');
    await page.evaluate(() => {
      window.__xray!.stop();
      window.__xrayClient.start({ hotkeys: [], axes: [['.sun', '.moon']] });
    });
    expect(await find()).toMatchObject({ kind: 'variant-locked', variants: { active: 'moon', wrongIn: ['moon'] } });
  });

  describe.each(['light', 'dark'] as const)('with the system in %s', (colorScheme) => {
    it.each([
      ['a media query', `:root { ${LIGHT} } @media (prefers-color-scheme: dark) { :root { ${DARK} } }`],
      ['light-dark()', ':root { color-scheme: light dark; --background: light-dark(#fff, #111); --muted: light-dark(#f5f5f5, #222); --border: light-dark(#ddd, #333) }'],
    ])('finds the same things locked: %s', async (_, css) => {
      await open(
        `${css} ${PAGE} #a { background: #f5f5f5 } #b { border: 1px solid #333 } #c { background: #f5f5f5 } @media (prefers-color-scheme: dark) { #c { background: #456 } }`,
        '<p id="a">a</p><p id="b">b</p><p id="c">c</p>',
        '',
        { colorScheme },
      );
      expect(await locked()).toEqual(['#a background-color', '#b border-color']);
      const wrong = await Promise.all([find('background-color', '#a'), find('border-color', '#b')]);
      expect(wrong.map((f) => f.variants!.wrongIn)).toEqual([['dark'], ['light']]);
    });
  });

  it('leaves the page as it was', async () => {
    await open(`${THEME} #t { background: #f5f5f5; color: #666 }`, '<p id="t">x</p>', 'class="dark" data-x="1"');
    const before = await page.content();
    expect(await locked()).toHaveLength(2);
    expect(await page.content()).toBe(before);
  });

  describe('lengths, where it is a remark and not a finding', () => {
    const DENSITY = `[data-density='high'] { --size-base: 20px; --space-1: 4px; --text-h3-fontSize: 12px } [data-density='low'] { --size-base: 28px; --space-1: 8px; --text-h3-fontSize: 20px }`;
    it.each([
      ['height: 28px', 'height', ' It is --size-base at low. This is high, where --size-base is 20px.'],
      ['font-size: 20px', 'font-size', ' It is --text-h3-fontSize at low. This is high, where --text-h3-fontSize is 12px.'],
      ['height: 8px', 'height', ''],
      ['padding: 28px', 'padding', ''],
    ])('%s', async (declaration, prop, remark) => {
      await open(`${DENSITY} #t { ${declaration} }`, '<p id="t">x</p>', 'data-density="high"');
      const finding = await find(prop);
      expect(finding).toMatchObject({ kind: 'untokenized', severity: 'low', tokens: [], variants: null });
      if (remark) expect(finding.message.endsWith(remark)).toBe(true);
      else expect(finding.message).not.toContain('It is');
    });

    it('not for a length that depends on the window', async () => {
      await open(`${DENSITY} [data-density='low'] { --size-tall: 100vh } [data-density='high'] { --size-tall: 10px } #t { height: 600px }`, '<p id="t">x</p>', 'data-density="high"');
      await page.setViewportSize({ width: 800, height: 600 });
      expect((await find('height')).message).not.toContain('--size-tall');
    });
  });

  it('restyles the page once for a theme, however many values there are', async () => {
    const values = Array.from({ length: 40 }, (_, i) => `#fa${(i + 10).toString(16).padStart(2, '0')}f5`);
    await open(`${THEME} ${values.map((v, i) => `.v${i} { background: ${v} }`).join('')}`, values.map((_, i) => `<p class="v${i}">x</p>`).join(''), 'class="dark"');
    const changes = await page.evaluate(async () => {
      let count = 0;
      const observer = new MutationObserver((records) => (count += records.length));
      observer.observe(document.documentElement, { attributes: true });
      window.__xray!.refresh();
      for (const el of document.querySelectorAll('p')) window.__xray!.inspect(el);
      await new Promise((r) => setTimeout(r));
      return count;
    });
    expect(changes).toBeLessThanOrEqual(4);
  });
});
