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

  /**
   * A theme or the variants of a component: the answer follows from reading each page. `#t`
   * holds a hardcoded value equal to a token, and `locked` is what it breaks in.
   */
  describe('a theme or a component', () => {
    const ROOT = `:root { ${LIGHT} } .dark { ${DARK} }`;
    const CALLOUT = `.callout-info { --callout-bg: #def; --callout-fg: #024; --callout-bd: #9cf }
      .callout-warn { --callout-bg: #fed; --callout-fg: #420; --callout-bd: #fc9 }`;
    const PARTS = '.callout-title { color: var(--callout-fg) } .callout-body { background: var(--callout-bg); border: 1px solid var(--callout-bd) }';
    const callout = (style: string, kind = 'callout-info') => `<div class="${kind}"><b class="callout-title">x</b><p class="callout-body" id="t" style="${style}">x</p></div>`;
    const DARK_AXIS = { dark: ['base', 'dark'] };
    const generic = (a: string, b: string) => `${a} { --bg: #def; --fg: #024; --bd: #9cf } ${b} { --bg: #fed; --fg: #420; --bd: #fc9 }
      .title { color: var(--fg) } .body { background: var(--bg); border-color: var(--bd) }`;
    const INFO = 'background-color: #def';

    type Row = [name: string, css: string, body: string, axes: Record<string, string[]>, locked: string[] | null, attrs?: string];

    it.each<Row>([
      ['read by the parts of a callout', `${ROOT} ${CALLOUT} ${PARTS}`, callout(INFO), DARK_AXIS, null],
      ['read by the callout itself', `${ROOT} ${CALLOUT} [class*="callout-"] { background: var(--callout-bg); color: var(--callout-fg) }`,
        `<div class="callout-info" id="t" style="${INFO}">x</div>`, DARK_AXIS, null],
      ['read by parts with other names', `.card-blue { --card-bg: #def; --card-text: #024; --card-line: #9cf } .card-pink { --card-bg: #fde; --card-text: #402; --card-line: #f9c }
        .title { color: var(--card-text) } .body { background: var(--card-bg); border: 1px solid var(--card-line) }`,
        `<div class="card-blue"><h3 class="title">x</h3><p class="body" id="t" style="${INFO}">x</p></div>`, {}, null],
      ['several on show at once', `${ROOT} ${CALLOUT} ${PARTS}`, `${callout(INFO)}${callout('', 'callout-warn').replace(' id="t"', '')}`, DARK_AXIS, null],
      ['with defaults on the root', `${ROOT} :root { --callout-bg: #eee; --callout-fg: #222; --callout-bd: #ccc } ${CALLOUT} ${PARTS}`, callout(INFO), DARK_AXIS, null],
      ['a base class and modifiers', `${ROOT} .callout { --callout-bg: #eee; --callout-fg: #222; --callout-bd: #ccc }
        .callout.info { --callout-bg: #def; --callout-fg: #024; --callout-bd: #9cf } .callout.warn { --callout-bg: #fed; --callout-fg: #420; --callout-bd: #fc9 } ${PARTS}`,
        callout(INFO, 'callout info'), DARK_AXIS, null],
      ['told apart by an attribute', `${ROOT} .callout[data-tone=info] { --callout-bg: #def; --callout-fg: #024; --callout-bd: #9cf }
        .callout[data-tone=warn] { --callout-bg: #fed; --callout-fg: #420; --callout-bd: #fc9 } ${PARTS}`,
        callout(INFO, 'callout" data-tone="info'), DARK_AXIS, null],
      ['tokens named for no component', `${ROOT} ${generic('.info', '.warn')}`, `<div class="info"><p class="body" id="t" style="${INFO}">x</p></div>`, DARK_AXIS, null],
      ['Bootstrap alerts, read by a part', `${ROOT} .alert { --bs-alert-bg: transparent; --bs-alert-color: inherit; --bs-alert-link-color: inherit; color: var(--bs-alert-color) }
        .alert-info { --bs-alert-bg: #def; --bs-alert-color: #024; --bs-alert-link-color: #013 } .alert-dark { --bs-alert-bg: #ccc; --bs-alert-color: #111; --bs-alert-link-color: #000 }
        .link { color: var(--bs-alert-link-color) } .inner { background: var(--bs-alert-bg) }`,
        `<div class="alert alert-info"><p class="inner" id="t" style="${INFO}">x</p></div>`, DARK_AXIS, null],
      ['a component with a dark kind of its own', `${ROOT} .navbar { --navbar-bg: #def; --navbar-fg: #024; --navbar-bd: #9cf } .navbar-dark { --navbar-bg: #024; --navbar-fg: #def; --navbar-bd: #013 }
        .brand { color: var(--navbar-fg) } .bar { background: var(--navbar-bg) }`,
        `<nav class="navbar"><p class="bar" id="t" style="${INFO}">x</p></nav>`, DARK_AXIS, null],
      ['a component with a theme in its name', `${ROOT} .card-theme-blue { --card-bg: #def; --card-fg: #024; --card-bd: #9cf } .card-theme-pink { --card-bg: #fde; --card-fg: #402; --card-bd: #f9c }
        .title { color: var(--card-fg) } .body { background: var(--card-bg) }`,
        `<div class="card card-theme-blue"><p class="body" id="t" style="${INFO}">x</p></div>`, DARK_AXIS, null],
      ['a callout in a dark theme, against the theme', `${ROOT} ${CALLOUT} ${PARTS}`, callout('background-color: #fff'), DARK_AXIS, ['dark'], 'class="dark"'],
      ['a callout with dark colours of its own', `${ROOT} ${CALLOUT} .dark .callout-info { --callout-bg: #024; --callout-fg: #def; --callout-bd: #036 }
        .dark .callout-warn { --callout-bg: #420; --callout-fg: #fed; --callout-bd: #630 } ${PARTS}`, callout(INFO), DARK_AXIS, ['dark']],

      ['.theme-dark on a section', `:root { ${LIGHT} } .theme-dark { ${DARK} } ${CARD}`,
        '<p>x</p><p>x</p><p>x</p><section class="theme-dark"><p id="t" style="background-color: #fff">x</p></section>', { 'theme-dark': ['base', 'theme-dark'] }, ['theme-dark']],
      ['a light section and a dark one', `.theme-light { ${LIGHT} } .theme-dark { ${DARK} } ${CARD}`,
        '<section class="theme-light"><p id="t" style="background-color: #fff">x</p></section><section class="theme-dark"><p>x</p></section>', { theme: ['dark', 'light'] }, ['dark']],
      ['[data-theme] on a preview', `[data-theme=ocean] { ${LIGHT} } [data-theme=forest] { ${DARK} } ${CARD}`,
        '<p>x</p><p>x</p><div data-theme="ocean"><p id="t" style="background-color: #fff">x</p></div>', { theme: ['forest', 'ocean'] }, ['forest']],
      ['[data-bs-theme] on any element', `:root, [data-bs-theme=light] { ${LIGHT} } [data-bs-theme=dark] { ${DARK} } ${CARD}`,
        '<p>x</p><p>x</p><div data-bs-theme="dark"><p id="t" style="background-color: #fff">x</p></div>', { 'bs-theme': ['base', 'dark', 'light'] }, ['dark']],
      ['a density on a toolbar', `:root { ${ROOMY} } .compact { ${TIGHT} } .tool { padding-top: var(--space-100) }`,
        '<p>x</p><p>x</p><p>x</p><div class="compact"><button class="tool" id="t" style="background-color: red">x</button></div>', { compact: ['base', 'compact'] }, null],
      ['a Salt density beside a theme', `${ROOT} .salt-density-high { --salt-spacing: 4px; --salt-size-base: 20px; --salt-curve: 2px } .salt-density-low { --salt-spacing: 12px; --salt-size-base: 36px; --salt-curve: 6px }
        .saltButton { padding-top: var(--salt-spacing) }`,
        '<p>x</p><div class="salt-density-high"><button class="saltButton" id="t" style="background-color: #fff">x</button></div>', { ...DARK_AXIS, density: ['high', 'low'] }, ['dark']],
      ['a library whose tokens all carry its name', `:root { --acme-background: #fff; --acme-foreground: #111; --acme-border: #ccc } .acme-dark { --acme-background: #111; --acme-foreground: #eee; --acme-border: #333 }
        .acme-button { background-color: var(--acme-background) }`, '<button class="acme-button" id="t" style="background-color: #fff">x</button>', { 'acme-dark': ['base', 'acme-dark'].sort() }, ['acme-dark']],
      ['no wording to go by, on the root', generic('.ocean', '.forest'), `<p id="t" style="${INFO}">x</p>`, { 'forest|ocean': ['forest', 'ocean'] }, ['forest'], 'class="ocean"'],
      ['no wording to go by, put on the root by a selector', `:root { --bg: #def; --fg: #024; --bd: #9cf } html.ocean { --bg: #012; --fg: #def; --bd: #036 }`,
        `<p id="t" style="${INFO}">x</p>`, { ocean: ['base', 'ocean'] }, ['ocean']],
      ['no wording to go by, but a colour scheme of its own', `:root { ${LIGHT} } .midnight { ${DARK} color-scheme: dark }`,
        '<p id="t" style="background-color: #fff">x</p>', { midnight: ['base', 'midnight'] }, ['midnight']],
      ['no wording to go by, but most of the palette', `:root { ${LIGHT} --card: #fafafa; --muted: #f5f5f5; --ring: #25e } .ocean { ${DARK} --card: #012; --muted: #123; --ring: #8af }`,
        '<p id="t" style="background-color: #fff">x</p>', { ocean: ['base', 'ocean'] }, ['ocean']],
    ])('%s', async (_, css, body, expected, locked, attrs) => {
      await open(css, body, attrs);
      expect(await axes()).toEqual(expected);
      const finding = await find('background-color');
      if (locked) expect(finding).toMatchObject({ kind: 'variant-locked', severity: 'high', variants: { wrongIn: locked } });
      else expect(finding?.severity).toBe('low');
    });

    it('says what a dismissed one was taken for', async () => {
      await open(`${ROOT} ${CALLOUT} ${PARTS} ${generic('.info', '.warn')}`, callout(INFO));
      expect(await find('background-color')).toMatchObject({ kind: 'literal', message: expect.stringContaining('is exactly --callout-bg') });
      expect(await dismissed()).toEqual([
        { name: 'callout', variants: ['info', 'warn'], tokens: 3, why: expect.stringContaining('named after the `callout` component') },
        { name: 'info|warn', variants: ['info', 'warn'], tokens: 3, why: expect.stringContaining('`axes` option') },
      ]);
    });

    it('is a theme where the axes option says so', async () => {
      await open(`${ROOT} ${CALLOUT} ${PARTS}`, callout(INFO), '', { axes: [['callout-info', 'callout-warn']] });
      expect(await find('background-color')).toMatchObject({ kind: 'variant-locked', severity: 'high', variants: { wrongIn: ['callout-warn'] } });
      expect(await dismissed()).toEqual([]);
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

  describe('a class that a variant is written with', () => {
    const box = (name: string, style = '') => `<p>x</p><div class="${name}"><p id="t" style="${style}">x</p></div>`;
    // Enough of a palette for a class with no wording to go by to be taken for a theme.
    const palette = (a: string, b: string, c: string) => `--background: ${a}; --card: ${a}; --foreground: ${b}; --ring: ${b}; --border: ${c}; --muted: ${c};`;
    const FIRST = palette('#fff', '#111', '#ccc');
    const SECOND = palette('#111', '#eee', '#333');
    const THIRD = palette('#123', '#def', '#456');
    const WHITE = 'background-color: #fff';
    /** Press a chip, and say what classes the page, the body and the container have then. */
    const flip = (label: string) =>
      page.evaluate((label) => {
        const xray = window.__xray!;
        xray.start();
        xray.pin(document.querySelector('#t')!);
        const root = document.querySelector('[data-xray="overlay"]')!.shadowRoot!;
        [...root.querySelectorAll<HTMLElement>('.panel .chip')].find((c) => c.textContent === label)!.click();
        return [document.documentElement.className, document.body.className, document.querySelector('#t')!.parentElement!.className];
      }, label);

    it.each<[string, string, string, Record<string, string[]>, string[] | null, string?]>([
      ['a density of a card', `:root { ${FIRST} } .card.compact { ${SECOND} }`, box('card', WHITE), { compact: ['base', 'compact'] }, ['compact']],
      ['the density written first', `:root { ${FIRST} } .compact.card { ${SECOND} }`, box('card', WHITE), { compact: ['base', 'compact'] }, ['compact']],
      ['a theme of the app', `:root { ${FIRST} } .app.dark { ${SECOND} }`, box('app', WHITE), { dark: ['base', 'dark'] }, ['dark']],
      ['a theme of the app, on what is inside it', `:root { ${FIRST} } .app.dark p { ${SECOND} }`, box('app', WHITE), { dark: ['base', 'dark'] }, ['dark']],
      ['a theme on the body', `:root { ${FIRST} } body.app.dark { ${SECOND} }`, `<script>document.body.className = 'app'</script>${box('', WHITE)}`, { dark: ['base', 'dark'] }, ['dark']],
      ['a theme with no wording to go by', `:root { ${FIRST} } .app.ocean { ${SECOND} color-scheme: dark }`, box('app', WHITE), { ocean: ['base', 'ocean'] }, ['ocean']],
      ['an attribute', `:root { ${FIRST} } .app[data-look=dark] { ${SECOND} }`, box('app', WHITE), { dark: ['base', 'dark'] }, ['dark']],
      ['two densities of a card', `:root { ${FIRST} } .card.compact { ${SECOND} } .card.cosy { ${THIRD} }`, box('card', WHITE), { 'compact|cosy': ['base', 'compact', 'cosy'] }, ['compact', 'cosy']],
      ['a card with a dark of its own', `:root { ${FIRST} } .dark { ${SECOND} } .card.dark { ${THIRD} }`, box('card', WHITE), { dark: ['base', 'dark'] }, ['dark']],
      ['a theme with a density of its own, all inside one container', `.lib { ${FIRST} } .lib.ocean { ${SECOND} } .lib.compact { ${THIRD} } .lib.ocean.compact { ${SECOND.replace('#111', '#222')} }`,
        '<div class="lib"><p id="t">x</p></div>', { ocean: ['base', 'ocean'], compact: ['base', 'compact'] }, null],
      ['two themes that each have a dark', `:root { ${FIRST} } .blue.dark { ${SECOND} } .blue.light { ${FIRST} } .red.dark { ${THIRD} } .red.light { ${palette('#fee', '#100', '#dcc')} }`,
        box(''), { 'blue|red': ['base', 'blue', 'red'], 'dark|light': ['base', 'dark', 'light'] }, null, 'class="blue dark"'],
    ])('is not a variant itself: %s', async (_, css, body, expected, wrongIn, attrs) => {
      await open(css, body, attrs);
      expect(await axes()).toEqual(expected);
      if (wrongIn) expect(await find('background-color')).toMatchObject({ kind: 'variant-locked', variants: { active: 'base', wrongIn } });
    });

    it('says nothing of what the variant cannot reach', async () => {
      await open(`:root { ${FIRST} } .card.compact { ${SECOND} }`, `<div class="card">x</div><p id="t" style="${WHITE}">x</p>`);
      expect(await find('background-color')).toMatchObject({ kind: 'literal', severity: 'low' });
    });

    it.each([
      ['.card.compact', 'card', 'compact', ['', '', 'card compact']],
      ['.app.dark', 'app', 'dark', ['', '', 'app dark']],
    ])('stays on when the variant is chosen: %s', async (selector, name, label, expected) => {
      await open(`:root { ${FIRST} } ${selector} { ${SECOND} }`, box(name));
      expect(await flip(label)).toEqual(expected);
      expect(await flip('base')).toEqual(['', '', name]);
    });

    it('stays on when the variant is there to begin with', async () => {
      await open(`:root { ${FIRST} } .card.compact { ${SECOND} }`, box('card compact'));
      expect(await flip('base')).toEqual(['', '', 'card']);
      expect(await flip('compact')).toEqual(['', '', 'card compact']);
    });
  });

  it("keeps a component's dark kind out of the theme's variants, as with Bootstrap's carousel", async () => {
    const carousel = (bg: string) => `--bs-carousel-indicator-active-bg: ${bg}; --bs-carousel-caption-color: ${bg}; --bs-carousel-control-icon-filter: ${bg};`;
    await open(
      `:root, [data-bs-theme=light] { ${LIGHT} } [data-bs-theme=dark] { ${DARK} }
       .carousel-dark { ${carousel('#000')} } :root, [data-bs-theme=light] { ${carousel('#fff')} } [data-bs-theme=dark] { ${carousel('#000')} }
       .carousel-caption { color: var(--bs-carousel-caption-color) } ${CARD}`,
      '<div class="carousel"><p class="carousel-caption" id="t" style="background-color: #fff">x</p></div>',
    );
    expect(await axes()).toEqual({ 'bs-theme': ['base', 'dark', 'light'] });
    expect(await dismissed()).toEqual([expect.objectContaining({ name: 'carousel-dark', why: expect.stringContaining('`carousel` component') })]);
    expect(await find('background-color')).toMatchObject({ variants: { axis: 'bs-theme', wrongIn: ['dark'] } });
  });

  describe('a theme and a density that set some of the same tokens', () => {
    const dark = `.dark { ${DARK} }`;
    const compact = `.compact { --background: #fafafa; --foreground: #222; --border: #ddd; ${TIGHT} }`;
    const SPLIT = { dark: ['base', 'dark'], compact: ['base', 'compact'] };

    it.each([
      ['theme first', `${compact} ${dark}`],
      ['density first', `${dark} ${compact}`],
    ])('are two axes when one element has both: %s', async (order, rules) => {
      const [background, space] = [order === 'theme first' ? '#fafafa' : '#111', '4px'];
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
      // What it is with that one off depends on the other, so it is mentioned and no more.
      const finding = await find('background-color');
      expect(finding).toMatchObject({ severity: expect.stringMatching(/low|medium/), variants: null });
      expect(finding!.message).toContain(` is --background at base. This is ${decides}, where --background is `);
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

      await open(`${css} #t { background-color: #fff }`, '<div id="t">x</div>', attrs);
      expect(await find('background-color')).toMatchObject({ kind: 'variant-locked', variants: { active: 'dark', wrongIn: expect.arrayContaining(['dark']) } });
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

      await open(`${THEME} #t { background-color: #fff }`, '<div id="t">x</div>', 'class="dark"', { axes: [axis] });
      expect(await find('background-color')).toMatchObject({ kind: 'variant-locked', variants: { active: 'dark', wrongIn: ['dark'] } });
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
