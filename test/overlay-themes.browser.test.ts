/**
 * The theme and density switches, on pages set up the ways that apps are.
 *
 * Most themes are a class or an attribute that is there for dark and absent for light, so on
 * the page as it opens nothing in the DOM says that there is a theme at all.
 */
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { findChromium, openPage } from './browser';

const chromium = await findChromium();

const LIGHT = '{ --bg: rgb(255, 255, 255); --fg: rgb(17, 17, 17); --line: rgb(221, 221, 221); }';
const DARK = '{ --bg: rgb(17, 17, 17); --fg: rgb(238, 238, 238); --line: rgb(51, 51, 51); }';
const ROOMY = '{ --space-1: 8px; --space-2: 16px; --space-3: 24px; }';
const TIGHT = '{ --space-1: 4px; --space-2: 8px; --space-3: 12px; }';
const REST = 'body { margin: 0; background: var(--bg); color: var(--fg); } p { margin: 0; height: 40px; background: var(--bg); }';
const page$ = (css: string, body = '<p id="x">x</p>', html = '', bodyTag = '') =>
  `<!doctype html><html${html}><head><style>${css} ${REST}</style></head><body${bodyTag}>${body}</body></html>`;

const WHITE = 'rgb(255, 255, 255)';
const BLACK = 'rgb(17, 17, 17)';

vi.setConfig({ testTimeout: 20_000 });

describe.skipIf(!chromium)('switching a theme that nothing on the page carries yet', () => {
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

  const open = async (html: string, target = '#x') => {
    page = await openPage(browser, html);
    await page.evaluate(() => window.__xray!.start());
    await page.locator('.toolbar[data-scan="done"]').waitFor();
    await pin(target);
  };
  const pin = (selector: string) => page.evaluate((s) => window.__xray!.pin(document.querySelector(s)!), selector);
  /** Each axis on offer, its variants, and the one in force in stars. */
  const chips = () =>
    page.evaluate(() =>
      [...document.querySelector('[data-xray="overlay"]')!.shadowRoot!.querySelectorAll('.axis')].map((axis) =>
        [...axis.querySelectorAll('.chip')].map((c) => (c.getAttribute('aria-pressed') === 'true' ? `*${c.textContent}*` : c.textContent)).join(' '),
      ),
    );
  const press = (label: string, row = 0) => page.locator('.panel .axis').nth(row).getByRole('button', { name: label, exact: true }).click();
  /** The start tag of everything a theme could have been put on, to the byte. */
  const tags = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('html, body, body *:not([data-xray])')].map((el) => (el.cloneNode(false) as Element).outerHTML.replace(/<\/.*/, '')),
    );
  const surface = (selector = '#x') => page.evaluate((s) => getComputedStyle(document.querySelector(s)!).backgroundColor, selector);

  /** How the theme is written, what the page has when it is light, and what carries it when dark. */
  const WAYS: Record<string, { css: string; html?: string; body?: string; bodyTag?: string; carrier?: string; dark: string }> = {
    'a class': { css: `:root ${LIGHT} .dark ${DARK}`, dark: 'class="dark"' },
    'a class, next to others': { css: `:root ${LIGHT} .dark ${DARK}`, html: ' class=" font-a  b " lang="en" style="color-scheme:light"', dark: 'class="font-a b dark" lang="en" style="color-scheme:light"' },
    'data-theme': { css: `:root ${LIGHT} [data-theme=dark] ${DARK}`, dark: 'data-theme="dark"' },
    'data-theme, which says light': { css: `:root ${LIGHT} [data-theme=dark] ${DARK}`, html: ' data-theme="light" lang="en"', dark: 'data-theme="dark" lang="en"' },
    'data-bs-theme': { css: `:root, [data-bs-theme=light] ${LIGHT} [data-bs-theme=dark] ${DARK}`, html: ' lang="en"', dark: 'lang="en" data-bs-theme="dark"' },
    'html.dark': { css: `:root ${LIGHT} html.dark ${DARK}`, dark: 'class="dark"' },
    ':root.dark': { css: `:root ${LIGHT} :root.dark ${DARK}`, dark: 'class="dark"' },
    ':root[data-theme=dark]': { css: `:root ${LIGHT} :root[data-theme=dark] ${DARK}`, dark: 'data-theme="dark"' },
    ':root:not(.dark)': { css: `:root:not(.dark) ${LIGHT} :root.dark ${DARK}`, dark: 'class="dark"' },
    ':root:not(.dark) over a dark root': { css: `:root ${DARK} :root:not(.dark) ${LIGHT}`, dark: 'class="dark"' },
    'body.dark': { css: `:root ${LIGHT} body.dark ${DARK}`, carrier: 'body', bodyTag: ' id="b"', dark: 'id="b" class="dark"' },
    'an element of the app': {
      css: `.app ${LIGHT} .app.dark ${DARK}`,
      body: '<main class="app"><section><p id="x">x</p></section></main>',
      carrier: '.app',
      dark: 'class="app dark"',
    },
  };
  for (const [name, { css, html, body, bodyTag, carrier = 'html', dark }] of Object.entries(WAYS)) {
    it(`offers it, switches it and puts it back: ${name}`, async () => {
      await open(page$(css, body, html, bodyTag));
      const before = await tags();
      const [row, ...others] = await chips();
      expect(others).toEqual([]);
      expect(row).toMatch(/^\*base\* dark/);
      expect(await surface()).toBe(WHITE);

      await press('dark');
      expect(await surface()).toBe(BLACK);
      expect((await chips())[0]).toMatch(/^base \*dark\*/);
      const wearing = await page.evaluate((s) => (document.querySelector(s)!.cloneNode(false) as Element).outerHTML, carrier);
      expect(wearing.slice(wearing.indexOf(' ') + 1, wearing.indexOf('>'))).toBe(dark);
      expect((await tags()).filter((tag, i) => tag !== before[i])).toHaveLength(1);

      await press('base');
      expect(await tags()).toEqual(before);
      expect((await chips())[0]).toMatch(/^\*base\* /);

      await press('dark');
      // Long enough for what a switch sets off to have come and gone.
      await page.locator('.toolbar[data-scan="done"]').waitFor();
      await page.evaluate(() => window.__xray!.refresh());
      expect(await surface()).toBe(BLACK);
      await page.evaluate(() => window.__xray!.stop());
      expect(await tags()).toEqual(before);
    });
  }

  it('puts a page that opened dark back to dark', async () => {
    await open(page$(`:root ${LIGHT} .dark ${DARK}`, undefined, ' class="dark  b" lang="en"'));
    const before = await tags();
    expect(await chips()).toEqual(['base *dark*']);
    await press('base');
    expect(await surface()).toBe(WHITE);
    expect(await chips()).toEqual(['*base* dark']);
    await page.evaluate(() => window.__xray!.stop());
    expect(await tags()).toEqual(before);
  });

  it('switches a dark section on a light page, and the page from outside it', async () => {
    await open(page$(`:root ${LIGHT} .dark ${DARK}`, '<p id="x">x</p><section class="dark"><p id="in">in</p></section>'), '#in');
    const before = await tags();
    expect(await chips()).toEqual(['base *dark*']);
    await press('base');
    expect([await surface('#in'), await surface()]).toEqual([WHITE, WHITE]);
    expect(await chips()).toEqual(['*base* dark']);
    await press('dark');
    expect([await surface('#in'), await surface()]).toEqual([BLACK, WHITE]);
    await pin('#x');
    expect(await chips()).toEqual(['*base* dark']);
    await press('dark');
    expect(await surface()).toBe(BLACK);
    await page.evaluate(() => window.__xray!.stop());
    expect(await tags()).toEqual(before);
  });

  it('has a row for the theme and a row for the density, and switches one without the other', async () => {
    await open(page$(`:root ${LIGHT} .dark ${DARK} :root ${ROOMY} .compact ${TIGHT}`));
    const before = await tags();
    expect((await chips()).sort()).toEqual(['*base* compact', '*base* dark']);
    const theme = (await chips()).findIndex((row) => row.includes('dark'));
    await press('dark', theme);
    await press('compact', 1 - theme);
    expect((await chips()).sort()).toEqual(['base *compact*', 'base *dark*']);
    expect(await page.evaluate(() => document.documentElement.className)).toBe('dark compact');
    await press('base', theme);
    expect(await page.evaluate(() => document.documentElement.className)).toBe('compact');
    await page.evaluate(() => window.__xray!.stop());
    expect(await tags()).toEqual(before);
  });

  it('offers a density that only a container can have inside one, and not outside', async () => {
    await open(page$(`.card ${ROOMY} .card.compact ${TIGHT}`, '<p id="x">x</p><div class="card"><p id="in">in</p></div>'));
    expect(await chips()).toEqual([]);
    await pin('#in');
    expect(await chips()).toEqual(['*base* compact']);
    await press('compact');
    expect(await page.evaluate(() => document.querySelector('.card')!.className)).toBe('card compact');
    await page.evaluate(() => window.__xray!.stop());
    expect(await page.evaluate(() => document.querySelector('.card')!.className)).toBe('card');
  });

  it('leaves alone a theme that the page has changed since', async () => {
    await open(page$(`:root ${LIGHT} .dark ${DARK}`));
    await press('dark');
    // The app's own switch, which finds the page dark.
    await page.evaluate(() => document.documentElement.classList.toggle('dark'));
    await page.locator('.chip[aria-pressed="true"]', { hasText: 'base' }).waitFor();
    // And again, which is the app's doing and not xray's.
    await page.evaluate(() => document.documentElement.classList.toggle('dark'));
    await page.locator('.chip[aria-pressed="true"]', { hasText: 'dark' }).waitFor();
    await press('base');
    await page.evaluate(() => window.__xray!.stop());
    expect(await page.evaluate(() => document.documentElement.className)).toBe('dark');
  });

  it('takes back its own class, and not what the page has added to it', async () => {
    await open(page$(`:root ${LIGHT} .dark ${DARK}`));
    await press('dark');
    await page.evaluate(() => document.documentElement.classList.add('modal-open'));
    await page.evaluate(() => window.__xray!.stop());
    expect(await page.evaluate(() => document.documentElement.className)).toBe('modal-open');
  });

  describe('what a row is called', () => {
    /** What each row shows before its chips, if anything, and what it is to a screen reader. */
    const rows = () =>
      page.evaluate(() =>
        [...document.querySelector('[data-xray="overlay"]')!.shadowRoot!.querySelectorAll('.axis')].map((axis) => [
          axis.querySelector('.label')?.textContent ?? null,
          axis.getAttribute('aria-label'),
        ] as [string | null, string]),
      );

    it.each<[string, string, [string | null, string][], string?]>([
      ['a class', `:root ${LIGHT} .dark ${DARK}`, [[null, 'Switch between base and dark']]],
      ['a class with a longer name than its chip', `.theme ${LIGHT} .theme-dark ${DARK}`, [[null, 'Switch between base and dark']], ' class="theme theme-dark"'],
      ['classes with nothing in common', `:root ${LIGHT} .dark ${DARK} .sepia ${DARK.replace('17, 17', '27, 17')}`, [[null, 'Switch between base, dark and sepia']]],
      ['classes that share a stem', `.density-high ${TIGHT} .density-low ${ROOMY}`, [['density', 'Switch density']], ' class="density-low"'],
      ['an attribute with one value', `:root ${LIGHT} [data-theme=dark] ${DARK}`, [[null, 'Switch between base and dark']]],
      ['an attribute with two', `[data-theme=light] ${LIGHT} [data-theme=dark] ${DARK}`, [['theme', 'Switch theme']], ' data-theme="light"'],
      ["Bootstrap's", `:root, [data-bs-theme=light] ${LIGHT} [data-bs-theme=dark] ${DARK}`, [['bs-theme', 'Switch bs-theme']]],
      ['two of them', `:root ${LIGHT} .dark ${DARK} [data-density=roomy] ${ROOMY} [data-density=tight] ${TIGHT}`, [[null, 'Switch between base and dark'], ['density', 'Switch density']], ' data-density="tight"'],
      ['two classes', `:root ${LIGHT} .dark ${DARK} :root ${ROOMY} .compact ${TIGHT}`, [[null, 'Switch between base and dark'], [null, 'Switch between base and compact']]],
    ])('%s', async (_, css, expected, html) => {
      await open(page$(css, undefined, html));
      expect((await rows()).sort()).toEqual([...expected].sort());
    });

    it('a configured one goes by its name', async () => {
      page = await openPage(browser, page$(`:root ${LIGHT} .dark ${DARK}`));
      await page.evaluate(() => {
        window.__xray!.stop();
        window.__xrayClient.start({ hotkeys: [], axes: [[':root', '.dark']] });
        window.__xray!.start();
      });
      await pin('#x');
      expect(await rows()).toEqual([['axis1', 'Switch axis1']]);
    });
  });

  it('marks which variant is in force and which are wrong, separately and in words', async () => {
    await open(page$(`:root ${LIGHT} .dark ${DARK} [data-density=high] ${TIGHT} [data-density=low] ${ROOMY} #x { background: ${WHITE}; gap: 8px; }`, undefined, ' data-density="low"'));
    const tiles = (prop: string) =>
      page.locator('.finding', { has: page.locator('.prop', { hasText: prop }) }).locator('.variants > div').evaluateAll((all) =>
        all.map((tile) => {
          const { color } = getComputedStyle(tile.querySelector('.verdict')!);
          return [tile.querySelector('dt span')!.textContent, tile.querySelector('.verdict')!.textContent!.trim(), !!tile.querySelector('[aria-current]'), color];
        }),
      );
    const [red, green] = ['rgb(252, 165, 165)', 'rgb(134, 239, 172)'];
    expect(await tiles('background-color')).toEqual([['base', 'match', true, green], ['dark', 'wrong', false, red]]);
    await press('dark', (await chips()).findIndex((row) => row.includes('dark')));
    await page.locator('.variants [aria-current]', { hasText: 'dark' }).waitFor();
    expect(await tiles('background-color')).toEqual([['base', 'match', false, green], ['dark', 'wrong', true, red]]);
    expect(await tiles('gap')).toEqual([['high', 'wrong', false, red], ['low', 'match', true, green]]);
  });
});
