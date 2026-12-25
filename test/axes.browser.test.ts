/**
 * Which conditions are axes of the page, on pages that show it: what is worn together, who
 * reads the tokens, and what switching one does to the element that carries it.
 */
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Finding } from '../src/client/analyse';
import { findChromium, openPage } from './browser';

const chromium = await findChromium();

const LIGHT = '--background: #fff; --foreground: #111; --border: #ccc;';
const DARK = '--background: #111; --foreground: #eee; --border: #333;';
const ROOMY = '--space-100: 8px; --space-200: 16px; --size-base: 28px;';
const TIGHT = '--space-100: 4px; --space-200: 8px; --size-base: 20px;';
const CARD = '.card { background-color: var(--background); padding-top: var(--space-100) }';

const BOOTSTRAP = `
  .btn { --bs-btn-bg: transparent; --bs-btn-color: #212529; --bs-btn-border-color: transparent;
    background-color: var(--bs-btn-bg); color: var(--bs-btn-color); border: 1px solid var(--bs-btn-border-color) }
  .btn:hover { border-color: var(--bs-btn-border-color) }
  .btn-primary { --bs-btn-color: #fff; --bs-btn-bg: #0d6efd; --bs-btn-border-color: #0d6efd }
  .btn-danger { --bs-btn-color: #fff; --bs-btn-bg: #dc3545; --bs-btn-border-color: #dc3545 }
  .btn-warning { --bs-btn-color: #000; --bs-btn-bg: #ffc107; --bs-btn-border-color: #ffc107 }`;

describe.skipIf(!chromium)('axes, in a real browser', () => {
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

  const open = async (css: string, body: string, attrs = '', config?: { axes?: string[][]; axisMinTokens?: number }) => {
    page = await openPage(browser, `<!doctype html><html ${attrs}><head><style>${css}</style></head><body>${body}</body></html>`);
    if (config) {
      await page.evaluate((options) => {
        window.__xray!.stop();
        window.__xrayClient.start({ hotkeys: [], ...options });
      }, config);
    }
  };
  const axes = () =>
    page.evaluate(() => Object.fromEntries(window.__xray!.diagnose().axes.map((a) => [a.name, [...a.variants].sort()])));
  const dismissed = () => page.evaluate(() => window.__xray!.diagnose().dismissedAxes);
  const find = (prop: string, selector = '#t'): Promise<Finding | undefined> =>
    page.evaluate(
      ([prop, selector]) => window.__xray!.inspect(document.querySelector(selector!)!).findings.find((f) => f.prop === prop),
      [prop, selector],
    );

  describe('the variants of a component', () => {
    it('are not an axis when the component is the only thing that reads the tokens', async () => {
      await open(`${BOOTSTRAP} .hero-cta { background-color: #0d6efd }`, '<button id="t" class="btn btn-primary hero-cta">x</button>');
      expect(await axes()).toEqual({});
      expect(await find('background-color')).toMatchObject({ kind: 'literal', severity: 'low' });
      expect(await dismissed()).toEqual([
        { name: 'btn', variants: ['btn', 'danger', 'primary', 'warning'], tokens: 3, why: expect.stringContaining('component') },
      ]);
    });

    it.each([
      ['before any is on the page', BOOTSTRAP, '<p id="t">x</p>'],
      [
        'with no plain one to start from',
        `.button { background-color: var(--button-bg); color: var(--button-fg); border-color: var(--button-bd) }
         .button--go { --button-bg: #0a0; --button-fg: #fff; --button-bd: #0a0 }
         .button--stop { --button-bg: #a00; --button-fg: #eee; --button-bd: #a00 }`,
        '<button class="button button--go">x</button>',
      ],
      [
        'told apart by an attribute',
        `.button { background-color: var(--button-bg); color: var(--button-fg); border-color: var(--button-bd) }
         .button[data-tone=go] { --button-bg: #0a0; --button-fg: #fff; --button-bd: #0a0 }
         .button[data-tone=stop] { --button-bg: #a00; --button-fg: #eee; --button-bd: #a00 }`,
        '<p>x</p><p>y</p><button class="button" data-tone="go">x</button>',
      ],
      [
        'read by the parts of the component',
        `.menu { --menu-bg: #fff; --menu-fg: #111; --menu-bd: #ccc; background-color: var(--menu-bg) }
         .menu-dark { --menu-bg: #111; --menu-fg: #eee; --menu-bd: #333 }
         .menu-item { color: var(--menu-fg) } .menu > * > a { border-color: var(--menu-bd) }`,
        '<p>x</p><p>y</p><p>z</p><ul class="menu menu-dark"><li class="menu-item">x</li></ul>',
      ],
    ])('%s', async (_, css, body) => {
      await open(css, body);
      expect(await axes()).toEqual({});
      expect(await dismissed()).toHaveLength(1);
    });
  });

  describe('a real axis', () => {
    const THEME = `:root { ${LIGHT} } .dark { ${DARK} } ${CARD}`;
    const theme = (name: string) => `.${name} { ${LIGHT} } .${name}-dark { ${DARK} }`;

    it.each<[string, string, string, string, Record<string, string[]>]>([
      ['.dark on the root', THEME, 'class="dark"', '<div class="card">x</div>', { dark: ['base', 'dark'] }],
      ['.dark not in use', THEME, '', '<div class="card">x</div>', { dark: ['base', 'dark'] }],
      ['.dark on a wrapper', THEME, '', '<p>x</p><p>x</p><p>x</p><div class="dark"><div class="card">x</div></div>', { dark: ['base', 'dark'] }],
      ['a theme on a wrapper, over a plain one', `${theme('theme')} ${CARD} .chip { color: var(--foreground) }`, '',
        '<p>x</p><p>x</p><p>x</p><div class="theme theme-dark"><div class="card">x</div></div>', { 'theme-dark': ['base', 'dark'] }],
      ['one whose components share its prefix', `${theme('acme')} .acme { color: var(--foreground) } .acme-card { background-color: var(--background) }`, '',
        '<div class="acme acme-dark"><div class="acme-card">x</div></div>', { 'acme-dark': ['base', 'dark'] }],
      ['a density class put on the component itself', `:root { ${ROOMY} } .compact { ${TIGHT} } .button { padding-top: var(--space-100) }`, '',
        '<button class="button compact">x</button>', { compact: ['base', 'compact'] }],
      ['Salt', `.salt-theme[data-mode=light] { ${LIGHT} } .salt-theme[data-mode=dark] { ${DARK} }
        .salt-theme { color: var(--foreground) }
        .salt-density-high { ${TIGHT} } .salt-density-medium { ${ROOMY} } .saltButton { padding-top: var(--space-100) }`, '',
        '<div class="salt-theme salt-density-medium" data-mode="light"><button class="saltButton">x</button></div>',
        { mode: ['dark', 'light'], density: ['high', 'medium'] }],
      ['two attributes on the root', `[data-theme=blueprint] { ${LIGHT} } [data-theme=paper] { ${DARK} }
        [data-density=tight] { ${TIGHT} } [data-density=regular] { ${ROOMY} } ${CARD}`, 'data-theme="paper" data-density="tight"',
        '<div class="card">x</div>', { theme: ['blueprint', 'paper'], density: ['regular', 'tight'] }],
      ['one read only by styles on elements', `:root { ${LIGHT} } .dark { ${DARK} background-color: var(--background) }`, '',
        '<div class="dark"><i style="color: var(--foreground)">x</i></div>', { dark: ['base', 'dark'] }],
      ['one spelt as a class and an attribute at once', `:root { ${LIGHT} } .dark, [data-theme=dark] { ${DARK} } ${CARD}`,
        'class="dark" data-theme="dark"', '<div class="card">x</div>', { theme: ['base', 'dark', 'dark'] }],
    ])('%s', async (_, css, attrs, body, expected) => {
      await open(css, body, attrs);
      expect(await axes()).toEqual(expected);
      expect((await dismissed()).filter((a) => a.tokens >= 3)).toEqual([]);
    });
  });

  describe('a theme and a density that set some of the same tokens', () => {
    const dark = `.dark { ${DARK} }`;
    const compact = `.compact { --background: #fafafa; --foreground: #222; --border: #ddd; ${TIGHT} }`;
    const SPLIT = { dark: ['base', 'dark'], compact: ['base', 'compact'] };

    it.each([
      ['theme first', `${compact} ${dark}`],
      ['density first', `${dark} ${compact}`],
    ])('are two axes when one element has both: %s', async (order, rules) => {
      const [background, space] = [order === 'theme first' ? '#111' : '#fafafa', '4px'];
      await open(
        `:root { ${LIGHT} ${ROOMY} } ${rules} ${CARD} #t { background-color: ${background}; padding-top: ${space} }`,
        '<div class="card" id="t">x</div>',
        'class="dark compact"',
      );
      expect(await axes()).toEqual(SPLIT);
      const padding = await find('padding-top');
      expect(padding).toMatchObject({ kind: 'variant-locked', variants: { axis: 'compact', active: 'compact', wrongIn: ['base'] } });
      // Whichever is declared last decides, and it is the other that makes no difference.
      const decides = order === 'theme first' ? 'dark' : 'compact';
      expect(await find('background-color')).toMatchObject({ variants: { axis: decides, active: decides, wrongIn: ['base'] } });
    });

    it('are two axes when a selector asks for both of one element', async () => {
      await open(`:root { ${LIGHT} } ${dark} .compact { ${LIGHT.replace('#fff', '#eee')} } .dark.compact { --background: #000 } ${CARD}`, '<div class="card">x</div>');
      expect(await axes()).toEqual(SPLIT);
    });

    it('keep their other variants beside them', async () => {
      const light = `.light { ${LIGHT} } .cosy { ${LIGHT.replace('#fff', '#fefefe')} }`;
      await open(`${light} ${compact} ${dark} ${CARD}`, '<div class="card">x</div>', 'class="dark compact"');
      expect(Object.values(await axes()).map((v) => v.filter((label) => label !== 'base'))).toEqual(
        expect.arrayContaining([['dark', 'light'], ['compact', 'cosy']]),
      );
    });

    it('are told apart once the page first puts both on', async () => {
      await open(`:root { ${LIGHT} } ${dark} .compact { ${LIGHT.replace('#fff', '#eee')} } ${CARD}`, '<div class="card">x</div>', 'class="dark"');
      await page.evaluate(() => window.__xray!.start());
      expect(Object.keys(await axes())).toEqual(['compact|dark']);
      await page.evaluate(() => document.documentElement.classList.add('compact'));
      await expect.poll(axes).toEqual(SPLIT);
    });
  });

  describe('a theme written with a negation', () => {
    it.each([
      [':root:not(.dark)', '.dark', 'class="dark"', 'dark'],
      [':root:not([data-theme=dark])', '[data-theme=dark]', 'data-theme="dark"', 'dark'],
      [':root:not(.dark)', ':where(.dark)', 'class="dark"', 'dark'],
      [':root:not(.dark, .dim)', ':is(.dark, .dim)', 'class="dark"', 'dark|dim'],
    ])('%s and %s', async (light, dark, attrs, name) => {
      const css = `${light} { ${LIGHT} } ${dark} { ${DARK} }`;
      await open(`${css} #t { background-color: #fff }`, '<div id="t">x</div>');
      expect(Object.keys(await axes())).toEqual([name]);
      expect(await find('background-color')).toMatchObject({ kind: 'variant-locked', severity: 'high', variants: { active: 'base' } });
      await page.close();

      await open(`${css} #t { background-color: #111 }`, '<div id="t">x</div>', attrs);
      expect(await find('background-color')).toMatchObject({ kind: 'variant-locked', variants: { active: 'dark', wrongIn: ['base'] } });
    });

    it('on something inside the page', async () => {
      await open(`html:not(.dark) .x { ${LIGHT} } html.dark .x { ${DARK} } #t { background-color: #fff }`, '<div class="x"><p id="t">x</p></div>');
      expect(await axes()).toEqual({ dark: ['base', 'dark'] });
      expect(await find('background-color')).toMatchObject({ kind: 'variant-locked', variants: { active: 'base', wrongIn: ['dark'] } });
    });
  });

  describe('configured axes', () => {
    const THEME = `:root { ${LIGHT} } .dark { ${DARK} }`;

    it.each([[['dark']], [['.dark']], [['html.dark']], [[':root', '.dark']]])('%j is checked against the page without it', async (axis) => {
      await open(`${THEME} #t { background-color: #fff }`, '<div id="t">x</div>', '', { axes: [axis] });
      expect(await find('background-color')).toMatchObject({ kind: 'variant-locked', severity: 'high', variants: { active: 'base', wrongIn: ['dark'] } });
      expect(await dismissed()).toEqual([]);
      await page.close();

      await open(`${THEME} #t { background-color: #111 }`, '<div id="t">x</div>', 'class="dark"', { axes: [axis] });
      expect(await find('background-color')).toMatchObject({ kind: 'variant-locked', variants: { active: 'dark', wrongIn: ['base'] } });
    });

    it('says so when nothing on the page is written against one', async () => {
      await open(`${THEME} #t { background-color: #fff }`, '<div id="t">x</div>', '', { axes: [['drak'], ['[class*="x"]']] });
      expect(await find('background-color')).toMatchObject({ kind: 'literal', severity: 'low' });
      expect((await dismissed()).map((a) => a.why)).toEqual([
        'configured, but no rule xray read mentions .drak',
        'configured as [class*="x"], which names no class or attribute to switch',
      ]);
    });

    it('takes the same one twice without saying anything twice', async () => {
      await open(`${THEME} #t { background-color: #fff }`, '<div id="t">x</div>', '', { axes: [['dark', '.dark'], ['dark']] });
      const findings = await page.evaluate(() => window.__xray!.inspect(document.querySelector('#t')!).findings);
      expect(findings).toMatchObject([{ kind: 'variant-locked', variants: { wrongIn: ['dark'] } }]);
    });
  });

  describe('switching an axis', () => {
    const attributes = () =>
      page.evaluate(() => [document.documentElement, document.querySelector('#w')!].map((el) => [el.getAttribute('class'), el.getAttribute('style')]));
    const press = async (label: string) => {
      const chip = page.locator('.axis button', { hasText: new RegExp(`^${label}$`) });
      await chip.click();
      await expect.poll(() => chip.getAttribute('aria-pressed')).toBe('true');
    };
    const pin = async () => {
      await page.evaluate(() => window.__xray!.start());
      await page.locator('#t').click();
    };

    it('puts class and style back as they were written', async () => {
      await open(`:root { ${LIGHT} } .theme-dark { ${DARK} } #t { background-color: #111 }`,
        '<div id="w" class=" app   theme-dark  wide " style="color:RED;  margin:0"><p id="t">x</p></div>');
      const before = await attributes();
      await pin();
      await press('base');
      expect((await attributes())[1]![0]!.split(/\s+/).filter(Boolean)).toEqual(['app', 'wide']);
      await press('theme-dark');
      expect(await attributes()).toEqual(before);
      await press('base');
      await press('theme-dark');
      expect(await attributes()).toEqual(before);
    });

    it.each(['[class*="theme-dark"]', '[class^="theme-dark"]', '[class$="theme-dark"]', '[class|="theme-dark"]', '[class="theme-dark"]', '[style*="dark"]'])(
      'never takes away an attribute it only matched part of: %s',
      async (selector) => {
        await open(`:root { ${LIGHT} } ${selector} { ${DARK} } [data-density=tight] { ${TIGHT} } [data-density=loose] { ${ROOMY} } .card { color: var(--foreground) } #t { padding-top: 4px }`,
          '<div id="w" class="theme-dark" style="--x: dark" data-density="tight"><p id="t">x</p></div>');
        expect(await axes()).toEqual({ density: ['loose', 'tight'] });
        const before = await attributes();
        await pin();
        await press('loose');
        await press('tight');
        expect(await attributes()).toEqual(before);
      },
    );

    it('reads ~= on class as the class it names', async () => {
      await open(`:root { ${LIGHT} } [class~="theme-dark"] { ${DARK} } #t { background-color: #111 }`, '<div id="w" class="app theme-dark"><p id="t">x</p></div>');
      expect(await axes()).toEqual({ 'theme-dark': ['base', 'theme-dark'] });
      const before = await attributes();
      await pin();
      await press('base');
      expect((await attributes())[1]![0]).toBe('app');
      await press('theme-dark');
      expect(await attributes()).toEqual(before);
    });
  });
});
