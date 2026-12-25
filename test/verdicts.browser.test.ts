/**
 * Verdicts that were wrong on real pages: optional tokens called missing, framework
 * internals reported as the author's, and values called broken in a theme that a second
 * rule takes care of.
 */
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Finding } from '../src/client/analyse';
import type { RecordDeps } from '../src/client/record';
import { bundleRecord, findChromium, openPage } from './browser';

const chromium = await findChromium();

const TOKENS = `
  :root { --space-100: 8px; --space-200: 16px; --radius-100: 4px; --leading-100: 20px; --empty-on-purpose: ;
    --surface: #ffffff; --text-primary: #141414; --border-subtle: #dddddd }`;
const CLASS = `${TOKENS} .dark { --surface: #0b0e14; --text-primary: #f0f0f0; --border-subtle: #3c3c3c }`;
const ATTR = `${TOKENS} [data-mode='dark'] { --surface: #0b0e14; --text-primary: #f0f0f0; --border-subtle: #3c3c3c }
  [data-mode='dim'] { --surface: #303030; --text-primary: #eeeeee; --border-subtle: #444444 }`;

describe.skipIf(!chromium)('verdicts, in a real browser', () => {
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

  const open = async (css: string, body: string, attrs = '', scripts: string[] = []) => {
    page = await openPage(browser, `<!doctype html><html ${attrs}><head><style>${css}</style></head><body>${body}</body></html>`, scripts);
  };
  const find = (prop: string, selector = '#t'): Promise<Finding | undefined> =>
    page.evaluate(
      ([prop, selector]) => window.__xray!.inspect(document.querySelector(selector!)!).findings.find((f) => f.prop === prop),
      [prop, selector],
    );

  describe('a property nothing sets', () => {
    const LIBRARY = ':root { --bs-body-color: #111 } .nav-link { --bs-nav-link-padding-x: 1rem; padding: 0 var(--bs-nav-link-padding-x); font-size: var(--bs-nav-link-font-size) }';
    const OPTIONAL = { kind: 'unresolved', severity: 'low', message: expect.stringMatching(/^No rule on this page sets --bs-nav-link-font-size, so this declaration from bootstrap does nothing/) };
    const DROPPED = { kind: 'unresolved', severity: 'high' };
    const vite = (path: string, css: string) => `<style data-vite-dev-id="${path}">${css}</style>`;
    const link = (url: string) => `<link rel="stylesheet" crossorigin href="${url}">`;
    const show = async (head: string, attrs = 'class="nav-link"', files = {}) => {
      page = await openPage(browser, `<!doctype html><html><head>${head}</head><body><a id="t" ${attrs}>x</a></body></html>`, [], { files });
      return find('font-size');
    };

    it.each([
      '/app/node_modules/bootstrap/dist/css/bootstrap.css',
      'C:/app/node_modules/.pnpm/bootstrap@5.3.9/node_modules/bootstrap/dist/css/bootstrap.css',
    ])('is a setting the package leaves open, in %s', async (path) => {
      expect(await show(vite(path, LIBRARY))).toMatchObject(OPTIONAL);
    });

    it.each([
      'https://cdn.jsdelivr.net/npm/bootstrap@5.3.9/dist/css/bootstrap.min.css',
      'https://unpkg.com/bootstrap@5.3.9/dist/css/bootstrap.css',
      'https://cdnjs.cloudflare.com/ajax/libs/bootstrap/5.3.9/css/bootstrap.css',
      'http://xray.test/node_modules/bootstrap/dist/css/bootstrap.css',
    ])('is one from %s', async (url) => {
      expect(await show(link(url), undefined, { [url]: LIBRARY })).toMatchObject(OPTIONAL);
    });

    const INSTALLED = vite('/app/node_modules/bootstrap/dist/css/bootstrap.css', LIBRARY);
    it.each<[string, string, string?, Record<string, string>?]>([
      ['a typo in the page\'s own stylesheet', `${INSTALLED}${vite('/app/src/index.css', '#t { font-size: var(--bs-nav-link-font-sise) }')}`],
      ['the same property read by the page\'s own stylesheet', `${INSTALLED}${vite('/app/src/index.css', '#t { font-size: var(--bs-nav-link-font-size) }')}`],
      ['a typo on the element', INSTALLED, 'class="nav-link" style="font-size: var(--bs-nav-link-font-sise)"'],
      ['a stylesheet that says nothing of where it is from', `<style>${LIBRARY}</style>`],
      ['the app\'s own stylesheet on another origin', link('https://assets.example.com/app.css'), undefined, { 'https://assets.example.com/app.css': LIBRARY }],
      ['a package whose theme was never loaded', vite('/app/node_modules/@acme/ui/button.css', '.nav-link { font-size: var(--acme-font-size) }')],
      ['a package\'s property that is set, but not here', `${INSTALLED}<style>.nav { --bs-nav-link-font-size: 20px }</style>`],
    ])('is still missing: %s', async (_, head, attrs, files) => {
      expect(await show(head, attrs, files)).toMatchObject(DROPPED);
    });
  });

  describe('var() with a fallback', () => {
    it.each<[string, string, string[]]>([
      ['a token', 'var(--gone, var(--space-100))', ['--space-100']],
      ['a token, with one of its own that is not needed', 'var(--gone, var(--space-100, 3px))', ['--space-100']],
      ['a token two levels down', 'var(--gone, var(--gone-too, var(--space-100)))', ['--space-100']],
      ['an expression built from a token', 'var( --gone , calc(var(--space-100) * 2))', ['--space-100']],
      ['tokens beside others', 'calc(var(--space-200) + var(--gone, var(--space-100)))', ['--space-200', '--space-100']],
      ['something missing that is never reached', 'var(--space-100, var(--gone))', ['--space-100']],
    ])('is tokenised when what renders is a token: %s', async (_, value, tokens) => {
      await open(`${TOKENS} #t { padding-top: ${value} }`, '<p id="t"></p>');
      expect(await find('padding-top')).toMatchObject({ kind: 'tokenized', severity: 'ok', tokens });
    });

    it.each([
      ['directly', 'var(--gone, 4px)', '--gone'],
      ['two levels down', 'var(--gone, var(--gone-too, 4px))', '--gone, --gone-too'],
      ['beside a token', 'calc(var(--space-100) + var(--gone, 4px))', '--gone'],
    ])('is still unresolved when what renders is hardcoded: %s', async (_, value, names) => {
      await open(`${TOKENS} #t { padding-top: ${value} }`, '<p id="t"></p>');
      expect(await find('padding-top')).toMatchObject({
        kind: 'unresolved',
        severity: 'medium',
        message: `${names} is not in scope here, so the fallback is what renders.`,
      });
    });

    it.each([
      ['no fallback', 'var(--gone)', '--gone'],
      ['a fallback that is missing too', 'var(--gone, var(--gone-too))', '--gone, --gone-too'],
    ])('is a dropped declaration when nothing renders: %s', async (_, value, names) => {
      await open(`${TOKENS} #t { padding-top: ${value} }`, '<p id="t"></p>');
      const finding = await find('padding-top');
      expect(finding).toMatchObject({ kind: 'unresolved', severity: 'high' });
      expect(finding!.message).toContain(`${names} is not in scope here: the declaration is dropped`);
    });

    it('leaves Tailwind\'s text utilities alone', async () => {
      await open(
        `:root { --text-sm: 14px; --text-sm--line-height: calc(1.25 / 0.875) }
         .text-sm { font-size: var(--text-sm); line-height: var(--tw-leading, var(--text-sm--line-height)) }`,
        '<p id="t" class="text-sm"></p>',
      );
      expect(await find('line-height')).toMatchObject({ kind: 'tokenized', tokens: ['--text-sm--line-height'] });
      expect(await page.evaluate(() => window.__xray!.record().findings)).toEqual([]);
    });

    it('trusts a conditional rule whose fallback resolves', async () => {
      await open(
        `${TOKENS} main { container-type: inline-size } #t { padding-top: 3px }
         @container (min-width: 1px) { #t { padding-top: var(--gone, var(--space-100)) } }`,
        '<main><p id="t"></p></main>',
      );
      expect(await find('padding-top')).toMatchObject({ kind: 'tokenized', tokens: ['--space-100'] });
    });
  });

  it('is not stopped by a rule that uses channels, or a relative colour, as a hue', async () => {
    await open(`${CLASS} .a { color: hsl(var(--channels)) } .b { color: hsl(from red h s l) } #t { background: #fff }`, '<p id="t"></p>');
    expect(await find('background-color')).toMatchObject({ kind: 'variant-locked', tokens: ['--surface'] });
  });

  it('sweeps past what a framework puts in the page while developing', async () => {
    const hosts = ['next-route-announcer', 'nextjs-portal', 'vite-error-overlay', 'astro-dev-toolbar', 'nuxt-devtools-frame'];
    const inner = '<style>.inner { padding: 8px; color: #141414 }</style><div class="inner" id="__inner__"></div>';
    await open(
      `${TOKENS} .inner, .mine { padding: 8px }`,
      hosts.map((h) => `<${h}><template shadowrootmode="open">${inner}</template><div class="inner"></div></${h}>`).join('') +
        `<my-card><template shadowrootmode="open">${inner}</template></my-card><p class="mine"></p>`,
    );
    const { findings, scanned } = await page.evaluate(() => window.__xray!.record());
    // The body, the author's own component with its insides, and the paragraph.
    expect(scanned.elements).toBe(4);
    expect([...new Set(findings.map((f) => f.example))].sort()).toEqual(['div.inner', 'p.mine']);
    expect(findings.every((f) => f.elements === 1)).toBe(true);
  });

  describe('tokens with short names', () => {
    const NAMES: [string, string][] = [
      ['--bg', '--fg'],
      ['--color-bg', '--color-text'],
      ['--bs-body-bg', '--bs-body-color'],
      ['--bgColor-default', '--fgColor-default'],
      ['--md-sys-color-surface', '--md-sys-color-on-surface'],
    ];
    const theme = (bg: string, fg: string) =>
      `:root { ${bg}: #ffffff; ${fg}: #111111; --edge: #dddddd } .dark { ${bg}: #101010; ${fg}: #eeeeee; --edge: #333333 }`;

    it.each(NAMES)('are named for their property: %s and %s', async (bg, fg) => {
      await open(`${theme(bg, fg)} #t { background: #ffffff; color: #111111 }`, '<p id="t"></p>');
      const locked = { kind: 'variant-locked', severity: 'high', variants: { wrongIn: ['dark'] } };
      expect(await find('background-color')).toMatchObject({ ...locked, tokens: [bg] });
      expect(await find('color')).toMatchObject({ ...locked, tokens: [fg] });
    });

    it.each(NAMES)('are not called broken where a second rule gets it right: %s and %s', async (bg, fg) => {
      await open(
        `${theme(bg, fg)} #t { background: #ffffff; color: #111111 } .dark #t { background: #101010; color: #eeeeee }`,
        '<p id="t"></p>',
      );
      expect(await find('background-color')).toMatchObject({ kind: 'literal', severity: 'low', tokens: [bg], variants: null });
      expect(await find('color')).toMatchObject({ kind: 'literal', severity: 'low', tokens: [fg], variants: null });
    });

    it('are still a coincidence on a property they are not named for', async () => {
      await open(`${theme('--bg', '--fg')} #t { color: #ffffff; background: #111111 }`, '<p id="t"></p>');
      for (const prop of ['color', 'background-color']) {
        const finding = await find(prop);
        expect(finding).toMatchObject({ kind: 'literal', severity: 'low' });
        expect(finding!.message).toContain('no token here is named for this property');
      }
    });
  });

  describe('a second rule for the other theme', () => {
    const background = (selector?: string) => find('background-color', selector);

    it.each([
      ['a descendant selector', '.dark #t { background: #0b0e14 }', ''],
      ['a utility class of its own', '.dark\\:bg-ink:is(.dark *) { background: #0b0e14 }', ''],
      ['a selector that excludes it', '.t { background: transparent } :root:not(.dark) .t { background: #fff } .dark .t { background: rgb(11 14 20) }', ''],
      ['a transition on the way', '#t { transition: all 1s 1s } .dark #t { background: #0b0e14 }', ''],
      ['with the page already in dark', '.dark #t { background: #0b0e14 }', 'class="dark"'],
      ['through a token', '.dark #t { background: var(--surface) }', ''],
    ])('is not called broken there: %s', async (_, css, attrs) => {
      await open(`${CLASS} .t { background: #fff } ${css}`, '<p id="t" class="t dark:bg-ink"></p><p id="bare" class="t"></p>', attrs);
      const before = await page.content();
      expect(await background()).toMatchObject({ kind: 'literal', severity: 'low', tokens: ['--surface'], variants: null });
      if (!attrs && !css.includes('.dark .t')) {
        expect(await background('#bare')).toMatchObject({ kind: 'variant-locked', variants: { wrongIn: ['dark'] } });
      }
      expect(await page.content()).toBe(before);
    });

    it('is called broken only where it is', async () => {
      await open(`${ATTR} .t { background: #fff } [data-mode='dark'] .t { background: #0b0e14 }`, '<p id="t" class="t"></p>', 'data-mode="light"');
      const finding = await background();
      expect(finding).toMatchObject({ kind: 'variant-locked', severity: 'high', variants: { wrongIn: ['dim'] } });
      expect(finding!.message).toContain('hardcoding it breaks dim.');
      expect(finding!.variants!.values.find((v) => v.label === 'dark')).toMatchObject({ value: 'rgb(11, 14, 20)', wrong: false });
    });

    it.each([
      ['a colour of its own', '.dark .t { background: #18181b }', 'rgb(24, 24, 27)'],
      ['nothing at all', '.t { background: transparent } :root:not(.dark) .t { background: #fff }', 'rgba(0, 0, 0, 0)'],
    ])('is drift, and says what is there, where the page chose something else: %s', async (_, css, value) => {
      await open(`${CLASS} .t { background: #fff } ${css}`, '<p id="t" class="t"></p>');
      expect(await background()).toMatchObject({
        kind: 'literal',
        severity: 'low',
        tokens: ['--surface'],
        variants: null,
        message: `rgb(255, 255, 255) is exactly --surface. In dark the page's own rules make it ${value}, not the token.`,
      });
    });

    it('says nothing more where the page chose the token\'s value', async () => {
      await open(`${CLASS} .t { background: #fff } .dark .t { background: #0b0e14 }`, '<p id="t" class="t"></p>');
      expect(await background()).toMatchObject({ kind: 'literal', message: 'rgb(255, 255, 255) is exactly --surface.' });
    });

    it('is still broken where the second rule is about something else, or loses', async () => {
      await open(`${CLASS} #t { background: #fff } .dark .t { color: red } .dark .t { background: #18181b }`, '<p id="t" class="t"></p>');
      expect(await background()).toMatchObject({ kind: 'variant-locked', variants: { wrongIn: ['dark'] } });
    });

    it('is broken only in the theme nothing handles', async () => {
      await open(`${ATTR} .t { background: #fff } [data-mode='dark'] .t { background: #18181b }`, '<p id="t" class="t"></p>', 'data-mode="light"');
      const finding = await background();
      expect(finding).toMatchObject({ kind: 'variant-locked', severity: 'high', variants: { wrongIn: ['dim'] } });
      expect(finding!.message).toContain('hardcoding it breaks dim.');
    });

    it('says it once for each theme that has something else', async () => {
      await open(
        `${ATTR} .t { padding: 8px; background: #fff } [data-mode='dark'] .t { background: #18181b } [data-mode='dim'] .t { background: #27272a }`,
        '<p id="t" class="t"></p>',
      );
      expect((await background())!.message).toBe(
        "rgb(255, 255, 255) is exactly --surface. In dark the page's own rules make it rgb(24, 24, 27), not the token." +
          " In dim the page's own rules make it rgb(39, 39, 42), not the token.",
      );
    });

    it('counts for lengths too', async () => {
      await open(
        `:root { --space-100: 8px; --space-200: 16px; --radius-100: 4px } .touch { --space-100: 16px; --space-200: 32px; --radius-100: 8px }
         .t { padding: 8px; border-radius: 4px } .touch .t { padding: 16px }`,
        '<p id="t" class="t"></p>',
      );
      expect(await find('padding')).toMatchObject({ kind: 'literal', tokens: ['--space-100'] });
      expect(await find('border-radius')).toMatchObject({ kind: 'variant-locked' });
      await page.addStyleTag({ content: '.touch .t { padding: 12px }' });
      await page.evaluate(() => window.__xray!.refresh());
      expect(await find('padding')).toMatchObject({
        kind: 'literal',
        message: "8px is exactly --space-100. Same value today, but it will not follow the token. In touch the page's own rules make it 12px, not the token.",
      });
    });

    it('gives the asynchronous sweep the same answer', async () => {
      await open(`${CLASS} .t { background: #fff } .dark #t { background: #0b0e14 }`, '<p id="t" class="t"></p><p class="t"></p>', '', [await bundleRecord()]);
      const kinds = await page.evaluate(async () => {
        const xray = window.__xray as never as { refresh(): void; resolver: RecordDeps['resolver']; collectedFor: RecordDeps['collectedFor'] };
        xray.refresh();
        const recording = await window.__xrayRecord.recordPageAsync({
          resolver: xray.resolver,
          collectedFor: (el) => xray.collectedFor(el),
          analyseOptions: { lengthTolerance: 1, colorTolerance: 0.02 },
        });
        return recording.findings.map((f) => f.kind).sort();
      });
      expect(kinds).toEqual(['literal', 'variant-locked']);
    });
  });

  describe('which token a near miss names', () => {
    /**
     * A browser lists custom properties in an order of its own, which changes from one run
     * to the next. Pin it, so that both orders are tried and not whichever turned up.
     */
    const inOrder = async (tokens: string[], css: string, direction: 1 | -1) => {
      const declared = direction === 1 ? tokens : [...tokens].reverse();
      await open(`:root { ${declared.join('; ')} } ${css}`, '<p id="t"></p>');
      await page.evaluate((direction) => {
        const proto = CSSStyleDeclaration.prototype;
        const item = proto.item;
        proto.item = function (this: CSSStyleDeclaration, i: number) {
          const names = Array.from({ length: this.length }, (_, n) => item.call(this, n));
          return names.sort((a, b) => direction * (a < b ? -1 : a > b ? 1 : 0))[i]!;
        };
        window.__xray!.refresh();
      }, direction);
    };
    const bothWays = async (tokens: string[], css: string, prop: string) => {
      const out: (Finding | undefined)[] = [];
      for (const direction of [1, -1] as const) {
        await inOrder(tokens, css, direction);
        out.push(await find(prop));
        await page.close();
      }
      expect(out[0]).toBeDefined();
      expect(out[1]).toEqual(out[0]);
      return out[0]!;
    };

    it('is the same whatever order the tokens come in', async () => {
      const finding = await bothWays(['--size-b: 16px', '--size-a: 17px'], '#t { width: 16.5px }', 'width');
      expect(finding).toMatchObject({ kind: 'off-scale', nearest: { name: '--size-a', value: '17px', delta: 0.5 } });
    });

    it('goes to the better name for the property, before the alphabet', async () => {
      const finding = await bothWays(['--a-gap: 16px', '--size-z: 17px'], '#t { width: 16.5px }', 'width');
      expect(finding).toMatchObject({ kind: 'off-scale', nearest: { name: '--size-z' } });
    });

    it('is settled the same way for colours', async () => {
      const finding = await bothWays(
        ['--accent: #336699', '--surface-b: #336699', '--surface-a: #336699'],
        '#t { background-color: #386699 }',
        'background-color',
      );
      expect(finding).toMatchObject({ kind: 'off-scale', nearest: { name: '--surface-a' } });
    });

    it('is still the nearer token when there is no tie', async () => {
      const width = await bothWays(['--size-a: 16px', '--a-gap: 17px'], '#t { width: 16.6px }', 'width');
      expect(width.nearest).toMatchObject({ name: '--a-gap' });
      const color = await bothWays(
        ['--surface: #336699', '--accent: #346799'],
        '#t { background-color: #346899 }',
        'background-color',
      );
      expect(color.nearest).toMatchObject({ name: '--accent' });
    });
  });
});
