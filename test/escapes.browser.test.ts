/**
 * Names with punctuation in them, which is most of what Tailwind emits: `.bg-\[\#fff\]`.
 *
 * A rule filed under the wrong name is lost without a word, so nothing is listed here by
 * hand. Every rule the browser says matches has to be one xray finds, whatever it is called.
 */
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bundleCssom, findChromium, openPage } from './browser';

const chromium = await findChromium();

const VARIANTS = [
  '', 'sm:hover:', '!', '-', '2xl:', '*:', '**:', '@md:', '@[17.5rem]:', '[&>svg]:', '[&_p+p]:', '[&~*]:', 'data-[state=open]:',
  'aria-[label="a.b"]:', "before:content-['#.x']:", 'group-[.is-open#x]:', 'not-[#id]:', 'has-[>img,~b]:', 'supports-[display:grid]:',
];
const NAMES = [
  'bg-[#ffffff]', 'text-[#0a0a0a]/50', 'p-1.5', 'w-1/2', 'text-[rgb(0,0,0)]', 'p-[calc(1rem+2px)]', 'w-[50%]', 'p-4!',
  "bg-[url('#a.b')]", '[--x:#fff]', 'a#b.c', 'a.b#c', '#a', '.a', 'a&b', 'a*b', 'a=b', 'a>b', 'a+b', 'a~b', 'a@b', 'a,b', 'a"b', "a'b",
  'a\\b', 'a{b}', 'a;b', 'a$b', 'a^b', 'a|b', 'a`b', 'a?b', 'a)b', 'a(b', 'a]b', 'a[b', '1', '10.5', '-1', '--a', 'caf\u00e9', '\u0085a', '\u65e5\u672c', 'a\u{1f600}b',
];
const CLASSES = VARIANTS.flatMap((variant) => NAMES.map((name) => variant + name));

/** `e` is the class as a selector and `n` its number. Each matches element `n` below. */
const SHAPES: ((e: string, n: number) => string)[] = [
  (e) => e,
  (e) => `div${e}`,
  (e) => `.ctx ${e}`,
  (e) => `.ctx > ${e}:not(.x\\#y)`,
  (e) => `${e}:not([title="#no.no"], .n\\)o)`,
  (e) => `[title="a#b.c \\"]) d"]${e}`,
  (e) => `:is(${e}, .x\\#y)`,
  (e) => `:where(.x\\.y, ${e}):not(#n\\.o)`,
  (e) => `${e}:nth-child(n of ${e})`,
  (_, n) => `:not(.x\\#y, #x\\.y)[data-n="${n}"]`,
  (_, n) => `#i\\#d\\.${n}`,
  // Every character as a number, which the browser may or may not write back.
  (e) => e.replace(/\\([^0-9a-f])/gi, (_, c: string) => `\\${c.codePointAt(0)!.toString(16)} `),
];

describe.skipIf(!chromium)('escaped names, in a real browser', () => {
  let browser: Browser;
  let page: Page;
  let cssom: string;
  beforeAll(async () => {
    browser = await chromium!.launch({ headless: true });
    cssom = await bundleCssom();
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });
  afterEach(async () => {
    await page?.close();
  });

  /**
   * An element for each class, each with a rule that sets `declarations`, and `rest` after
   * them. All have the class `low`, and the last element has `plain` in place of a name.
   */
  const open = async (declarations: string, rest = '') => {
    page = await openPage(
      browser,
      `<!doctype html><html><head><style>
        :root { --background: #fff; --foreground: #111; --border: #ccc; --gap: 16px }
        .dark { --background: #111; --foreground: #eee; --border: #333 }
      </style></head><body><main class="ctx"></main></body></html>`,
      [cssom],
    );
    const escaped = await page.evaluate((all) => all.map((c) => `.${CSS.escape(c)}`), CLASSES);
    // The first of each name by itself, and then each in one shape after another.
    const selectors = escaped.map((e, n) => (n < NAMES.length ? e : SHAPES[(n + Math.floor(n / NAMES.length)) % SHAPES.length]!(e, n)));
    await page.evaluate(
      ({ classes, selectors, declarations, rest }) => {
        const main = document.querySelector('main')!;
        for (const [n, cls] of [...classes, 'plain'].entries()) {
          const el = document.createElement('div');
          el.className = `${cls} low`;
          Object.assign(el, { id: `i#d.${n}`, title: 'a#b.c "]) d' });
          el.dataset.n = String(n);
          main.append(el);
        }
        const style = document.createElement('style');
        style.textContent = [...selectors, '.plain'].map((s) => `${s} { ${declarations} }`).join('\n') + rest;
        document.head.append(style);
      },
      { classes: CLASSES, selectors, declarations, rest },
    );
    return selectors;
  };

  it('finds every rule that the browser matches', async () => {
    const selectors = await open('padding: 8px');
    const { missed, matched } = await page.evaluate(() => {
      const collected = window.__xrayCssom.collectRules();
      const missed: string[] = [];
      let matched = 0;
      for (const el of document.querySelectorAll('main > *')) {
        const found = new Set(window.__xrayCssom.matchedRules(el, collected));
        for (const rule of collected.rules) {
          if (!el.matches(rule.selector)) continue;
          matched++;
          if (!found.has(rule)) missed.push(rule.selector);
        }
      }
      return { missed, matched };
    });
    expect(missed).toEqual([]);
    // Each element has its own rule, or this has checked nothing.
    expect(matched).toBeGreaterThan(selectors.length);
  }, 60_000);

  it('reports what the same declarations get under a plain class', async () => {
    const selectors = await open('background-color: #ffffff; padding: 8px');
    const all = await page.evaluate(() => {
      window.__xray!.refresh();
      return [...document.querySelectorAll('main > *')].map((el) =>
        window.__xray!.inspect(el).findings.map((f) => `${f.prop} ${f.kind} ${f.severity} ${f.computed} ${f.tokens.join()}`).sort().join('; '),
      );
    });
    const plain = all.pop()!;
    expect(plain).toContain('background-color variant-locked high');
    expect(plain).toContain('padding untokenized');
    expect(selectors.flatMap((selector, n) => (all[n] === plain ? [] : [`${selector}: ${all[n] || 'nothing'}`]))).toEqual([]);
  }, 60_000);

  // Which is right turns on how specific each selector is, and so on where each name ends.
  it.each(['.low', '.low.low', '.low.low.low'])('knows which declaration wins against a later %s', async (low) => {
    const selectors = await open('padding: 8px', `${low} { padding: 9px }`);
    const wrong = await page.evaluate((selectors) => {
      const collected = window.__xrayCssom.collectRules();
      return selectors.flatMap((selector, n) => {
        const el = document.querySelector(`[data-n="${n}"]`)!;
        const [said, is] = [window.__xrayCssom.specifiedValue(el, 'padding-top', collected)?.value, getComputedStyle(el).paddingTop];
        return said === is ? [] : [`${selector}: ${said}, and it is ${is}`];
      });
    }, selectors);
    expect(wrong).toEqual([]);
  }, 60_000);

  it.each([['2024', 'html.\\32 024'], ['a>b', 'html.a\\>b'], ['x#y', 'html.x\\#y']])('knows a theme whose class is %s', async (name, selector) => {
    page = await openPage(
      browser,
      `<!doctype html><style>:root { --background: #fff; --foreground: #111; --border: #ccc }
        ${selector} { --background: #111; --foreground: #eee; --border: #333 } p { background: #fff }</style><p>x</p>`,
    );
    const seen = await page.evaluate(() => ({
      axes: window.__xray!.diagnose().axes.map((a) => a.variants.sort()),
      kinds: window.__xray!.inspect(document.querySelector('p')!).findings.map((f) => f.kind),
    }));
    expect(seen).toEqual({ axes: [['base', name].sort()], kinds: ['variant-locked'] });
  }, 30_000);

  it('finds rules by a name in the wrong case on a page in quirks mode, as the browser does', async () => {
    const found = async (doctype: string) => {
      page = await openPage(browser, `${doctype}<style>.Card { padding: 8px } #Main { margin: 8px }</style><p id="main" class="cARD">x</p>`);
      const props = await page.evaluate(() => window.__xray!.inspect(document.querySelector('p')!).findings.map((f) => f.prop).sort());
      await page.close();
      return props;
    };
    expect(await found('')).toEqual(['margin', 'padding']);
    expect(await found('<!doctype html>')).not.toContain('padding');
  }, 30_000);
});
