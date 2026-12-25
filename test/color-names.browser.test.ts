/**
 * What a hardcoded value is called when it equals a token, by what the token's name says
 * about the property. One truth table per naming system, each row readable off its CSS: a
 * value is broken in dark when every token it could have been meant to be changes there.
 */
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Finding } from '../src/client/analyse';
import { findChromium, openPage } from './browser';

const chromium = await findChromium();

/** Light value, then the dark one where it changes. */
type Theme = Record<string, [string, string?]>;
/** Property, value, and the token it is locked to. Null for drift. */
type Row = [prop: string, value: string, locked: string | null, says?: string];

const css = (theme: Theme) => {
  const block = (at: 0 | 1) => Object.entries(theme).flatMap(([name, values]) => (values[at] ? [`${name}: ${values[at]}`] : [])).join('; ');
  return `:root { ${block(0)} } .dark { ${block(1)} }`;
};

const SHADCN: Theme = {
  '--background': ['oklch(1 0 0)', 'oklch(0.145 0 0)'],
  '--foreground': ['oklch(0.145 0 0)', 'oklch(0.985 0 0)'],
  '--card': ['oklch(1 0 0)', 'oklch(0.205 0 0)'],
  '--card-foreground': ['oklch(0.145 0 0)', 'oklch(0.985 0 0)'],
  '--popover': ['oklch(1 0 0)', 'oklch(0.205 0 0)'],
  '--popover-foreground': ['oklch(0.145 0 0)', 'oklch(0.985 0 0)'],
  '--primary': ['oklch(0.205 0 0)', 'oklch(0.922 0 0)'],
  '--primary-foreground': ['oklch(0.985 0 0)', 'oklch(0.205 0 0)'],
  '--secondary': ['oklch(0.97 0 0)', 'oklch(0.269 0 0)'],
  '--secondary-foreground': ['oklch(0.205 0 0)', 'oklch(0.985 0 0)'],
  '--muted': ['oklch(0.97 0 0)', 'oklch(0.269 0 0)'],
  '--muted-foreground': ['oklch(0.556 0 0)', 'oklch(0.708 0 0)'],
  '--accent': ['oklch(0.97 0 0)', 'oklch(0.269 0 0)'],
  '--accent-foreground': ['oklch(0.205 0 0)', 'oklch(0.985 0 0)'],
  '--destructive': ['oklch(0.577 0.245 27.325)', 'oklch(0.704 0.191 22.216)'],
  '--border': ['oklch(0.922 0 0)', 'oklch(1 0 0 / 10%)'],
  '--input': ['oklch(0.922 0 0)', 'oklch(1 0 0 / 15%)'],
  '--ring': ['oklch(0.708 0 0)', 'oklch(0.556 0 0)'],
  '--chart-1': ['oklch(0.646 0.222 41.116)', 'oklch(0.488 0.243 264.376)'],
};

const SYSTEMS: [string, Theme, Row[]][] = [
  [
    'the names of shadcn/ui, without partners',
    {
      '--background': ['#fff', '#111'],
      '--foreground': ['#111', '#eee'],
      '--border': ['#ddd', '#333'],
      '--muted': ['#f5f5f5', '#222'],
      '--card': ['#fafafa', '#181818'],
      '--primary': ['#2255ee', '#88aaff'],
    },
    [
      ['background-color', '#f5f5f5', '--muted'],
      ['background-color', '#fafafa', '--card'],
      ['border-top-color', '#ddd', '--border'],
      ['background-color', '#2255ee', '--primary'],
      ['color', '#2255ee', '--primary'],
      ['fill', '#111', '--foreground'],
      ['caret-color', '#111', '--foreground'],
      ['stroke', '#2255ee', '--primary'],
      ['outline-color', '#2255ee', '--primary'],
      ['background-color', '#fff', '--background'],
      // Named for something else.
      ['color', '#fff', null, 'no token here is named for this property.'],
      ['fill', '#fff', null],
      ['border-top-color', '#fff', null],
      ['color', '#ddd', null],
      ['background-color', '#ddd', null],
      ['background-color', '#111', null],
      ['border-top-color', '#111', null],
      ['border-top-color', '#fafafa', null],
      // Everybody's near-white, on text and on a line, and nothing to say it is a surface.
      ['color', '#f5f5f5', null, 'often the same by chance'],
      ['border-top-color', '#f5f5f5', null, 'often the same by chance'],
    ],
  ],
  [
    'shadcn/ui as Tailwind 4 writes it',
    SHADCN,
    [
      // Three tokens share this one, and all three change.
      ['background-color', 'oklch(0.97 0 0)', '--muted'],
      ['border-top-color', 'oklch(0.97 0 0)', '--muted'],
      ['background-color', 'oklch(0.205 0 0)', '--primary'],
      ['border-top-color', 'oklch(0.205 0 0)', '--primary'],
      ['background-color', 'oklch(0.577 0.245 27.325)', '--destructive'],
      ['color', 'oklch(0.577 0.245 27.325)', '--destructive'],
      ['border-top-color', 'oklch(0.577 0.245 27.325)', '--destructive'],
      ['background-color', '#fff', '--background'],
      ['border-top-color', 'oklch(0.922 0 0)', '--border'],
      ['background-color', 'oklch(0.922 0 0)', '--input'],
      ['outline-color', 'oklch(0.708 0 0)', '--ring'],
      ['color', 'oklch(0.556 0 0)', '--muted-foreground'],
      ['fill', 'oklch(0.556 0 0)', '--muted-foreground'],
      ['fill', 'oklch(0.646 0.222 41.116)', '--chart-1'],
      ['background-color', 'oklch(0.646 0.222 41.116)', '--chart-1'],
      // `--background`, `--card` and `--popover` are all this white, and none is for text.
      ['color', '#fff', null],
      ['fill', '#fff', null],
      ['color', 'oklch(0.97 0 0)', null, 'often the same by chance'],
      ['color', 'oklch(0.922 0 0)', null],
      ['background-color', 'oklch(0.556 0 0)', null],
      ['background-color', 'oklch(0.145 0 0)', null],
      ['background-color', 'oklch(0.708 0 0)', null],
      ['border-top-color', 'oklch(0.145 0 0)', null],
      ['color', 'oklch(0.646 0.222 41.116)', null],
    ],
  ],
  [
    'Radix Themes scales',
    {
      '--accent-9': ['#3e63dd'], // The same in both, as it is there.
      '--accent-11': ['#3a5bc7', '#9eb1ff'],
      '--accent-contrast': ['#fff'],
      '--gray-1': ['#fcfcfc', '#111111'],
      '--gray-7': ['#cecece', '#484848'],
      '--gray-9': ['#8d8d8d', '#6e6e6e'],
      '--gray-12': ['#202020', '#eeeeee'],
      '--color-background': ['#ffffff', '#111111'],
    },
    [
      ['color', '#3a5bc7', '--accent-11'],
      ['background-color', '#fcfcfc', '--gray-1'],
      ['background-color', '#8d8d8d', '--gray-9'],
      ['border-top-color', '#cecece', '--gray-7'],
      ['background-color', '#ffffff', '--color-background'],
      ['background-color', '#3e63dd', null],
      ['color', '#3e63dd', null],
      ['color', '#ffffff', null],
      ['color', '#fcfcfc', null],
      ['color', '#202020', null, 'often the same by chance'],
    ],
  ],
  [
    'Material',
    {
      '--md-sys-color-primary': ['#6750a4', '#d0bcff'],
      '--md-sys-color-on-primary': ['#ffffff', '#381e72'],
      '--md-sys-color-primary-container': ['#eaddff', '#4f378b'],
      '--md-sys-color-on-primary-container': ['#21005d', '#eaddff'],
      '--md-sys-color-surface': ['#fef7ff', '#141218'],
      '--md-sys-color-on-surface': ['#1d1b20', '#e6e0e9'],
      '--md-sys-color-outline': ['#79747e', '#938f99'],
      '--md-sys-color-shadow': ['#000000'],
    },
    [
      ['background-color', '#6750a4', '--md-sys-color-primary'],
      ['color', '#6750a4', '--md-sys-color-primary'],
      ['border-top-color', '#6750a4', '--md-sys-color-primary'],
      ['color', '#ffffff', '--md-sys-color-on-primary'],
      ['background-color', '#eaddff', '--md-sys-color-primary-container'],
      ['fill', '#21005d', '--md-sys-color-on-primary-container'],
      ['border-top-color', '#79747e', '--md-sys-color-outline'],
      ['background-color', '#ffffff', null],
      ['background-color', '#1d1b20', null],
      ['background-color', '#21005d', null],
      ['background-color', '#79747e', null],
      ['background-color', '#000000', null],
      ['color', '#fef7ff', null],
      ['color', '#eaddff', null],
    ],
  ],
  [
    'Bootstrap',
    {
      '--bs-primary': ['#0d6efd'],
      '--bs-dark': ['#212529'],
      '--bs-white': ['#fff'],
      '--bs-body-bg': ['#fff', '#212529'],
      '--bs-body-color': ['#212529', '#dee2e6'],
      '--bs-emphasis-color': ['#000', '#fff'],
      '--bs-secondary-bg': ['#e9ecef', '#343a40'],
      '--bs-link-color': ['#0d6efd', '#6ea8fe'],
      '--bs-border-color': ['#dee2e6', '#495057'],
    },
    [
      ['background-color', '#fff', '--bs-body-bg'],
      ['background-color', '#e9ecef', '--bs-secondary-bg'],
      ['color', '#212529', '--bs-body-color'],
      ['color', '#0d6efd', '--bs-link-color'],
      ['border-top-color', '#dee2e6', '--bs-border-color'],
      // A button in the primary colour, which is the same in both.
      ['background-color', '#0d6efd', null],
      ['border-top-color', '#0d6efd', null],
      ['background-color', '#212529', null],
      ['background-color', '#000', null],
      ['color', '#fff', null],
      ['color', '#e9ecef', null],
    ],
  ],
  [
    'a palette that stays and names that move over it',
    {
      '--blue-400': ['#60a5fa'],
      '--blue-600': ['#2563eb'],
      '--red-600': ['#dc2626', '#f87171'],
      '--brand': ['var(--blue-600)', 'var(--blue-400)'],
      '--surface-1': ['#f8f9fa', '#212529'],
      '--text-1': ['#212529', '#f1f3f5'],
      '--white': ['#fff'],
      '--sheet': ['#fff', '#000'],
      '--shadow-color': ['#777777', '#111111'],
    },
    [
      ['background-color', '#dc2626', '--red-600'],
      ['color', '#dc2626', '--red-600'],
      ['background-color', '#f8f9fa', '--surface-1'],
      ['color', '#212529', '--text-1'],
      [
        'background-color',
        '#2563eb',
        null,
        'is exactly --brand, which changes with dark, and also --blue-600, which does not. Neither is named for this property, so there is no telling which was meant.',
      ],
      ['color', '#2563eb', null],
      ['background-color', '#fff', null, 'often the same by chance'],
      ['background-color', '#777777', null],
      ['color', '#777777', null],
    ],
  ],
];

describe.skipIf(!chromium)('what a token is named for, in a real browser', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium!.launch({ headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  const open = async (css: string, body: string) => {
    await page?.close();
    page = await openPage(browser, `<!doctype html><html><head><style>${css}</style></head><body>${body}</body></html>`);
  };
  const find = (prop: string, selector = '#t'): Promise<Finding> =>
    page.evaluate(
      ([prop, selector]) => window.__xray!.inspect(document.querySelector(selector!)!).findings.find((f) => f.prop === prop)! as Finding,
      [prop, selector],
    );

  describe.each(SYSTEMS)('%s', (_, theme, rows) => {
    beforeAll(async () => {
      await open(
        css(theme) + rows.map(([prop, value], i) => `#r${i} { ${prop}: ${value}; border-style: solid; outline-style: solid }`).join(''),
        rows.map((_, i) => `<p id="r${i}"></p>`).join(''),
      );
    }, 60_000);

    it.each(rows.map((row, i) => [row[0], row[1], row[2] ?? 'drift', i, row] as const))('%s: %s is %s', async (_p, _v, _t, i, row) => {
      const [prop, , locked, says] = row;
      const finding = await find(prop, `#r${i}`);
      if (locked) {
        expect(finding).toMatchObject({ kind: 'variant-locked', severity: 'high', variants: { wrongIn: ['dark'] } });
        expect(finding.tokens[0]).toBe(locked);
        expect(finding.message).toContain(`is ${locked} at base only.`);
      } else {
        expect(finding).toMatchObject({ kind: 'literal', severity: 'low', variants: null });
      }
      if (says) expect(finding.message).toContain(says);
    });
  });

  /**
   * Every colour of each system, light and dark, on three kinds of property. Nothing here has
   * text in it, so there is only the names to go by, and they are the same in both.
   */
  it.each(SYSTEMS)('locks the same colours with the page in dark: %s', async (_, theme) => {
    const colors = [...new Set(Object.values(theme).flat())].filter((value) => !value!.includes('var('));
    const rows = colors.flatMap((value) => ['background-color', 'color', 'border-top-color'].map((prop) => [prop, value!] as const));
    await open(css(theme) + rows.map(([prop, value], i) => `#r${i} { ${prop}: ${value}; border-style: solid }`).join(''), rows.map((_, i) => `<p id="r${i}"></p>`).join(''));
    const judge = () =>
      page.evaluate(
        (props) => {
          window.__xray!.refresh();
          return props.map((prop, i) => window.__xray!.inspect(document.querySelector(`#r${i}`)!).findings.find((f) => f.prop === prop)! as Finding);
        },
        rows.map(([prop]) => prop),
      );
    const light = await judge();
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    const dark = await judge();
    let agreed = 0;
    for (const [i, row] of rows.entries()) {
      const [locked, not] = light[i]!.kind === 'variant-locked' ? [light[i]!, dark[i]!] : [dark[i]!, light[i]!];
      if (locked.kind !== 'variant-locked') continue;
      if (not.kind === 'variant-locked') {
        agreed++;
        // Two tokens can fit, one on each side, and then each is wrong where the other is right.
        if (not.tokens[0] === locked.tokens[0]) expect(not.variants!.wrongIn, row.join()).toEqual(locked.variants!.wrongIn);
        continue;
      }
      // Either it is something else in this one, or it is text in white or black. It says so.
      expect(not.message, row.join()).toContain(`It is ${locked.tokens[0]} at `);
      if (not.kind !== 'literal') expect(row[0]).toBe('color');
    }
    expect(agreed).toBeGreaterThan(4);
  });

  it('gives the same answers with the page in dark', async () => {
    const swapped = Object.fromEntries(Object.entries(SHADCN).map(([name, [light, dark]]) => [name, [dark!, light] as [string, string]]));
    await open(`${css(swapped)} #t { background: oklch(0.269 0 0); color: oklch(0.269 0 0) }`, '<p id="t"></p>');
    expect(await find('background-color')).toMatchObject({ kind: 'variant-locked' });
    expect(await find('color')).toMatchObject({ kind: 'literal' });
  });

  it('needs every candidate to be wrong in the same variant', async () => {
    const themes = (dim: string, dark: string) => `:root { --one: #2255ee; --two: #2255ee; --x: 1px; --z: 1px }
      [data-theme='dim'] { --one: #111111; ${dim}; --x: 2px; --z: 2px } [data-theme='dark'] { --two: #eeeeee; ${dark}; --x: 3px; --z: 3px } #t { background: #2255ee }`;
    await open(themes('--y: 0', '--y: 0'), '<p id="t"></p>');
    expect(await find('background-color')).toMatchObject({ kind: 'literal', variants: null });
    await open(themes('--y: 0', '--one: #cccccc'), '<p id="t"></p>');
    const finding = await find('background-color');
    expect(finding).toMatchObject({ kind: 'variant-locked', tokens: ['--one', '--two'], variants: { wrongIn: ['dark'] } });
    expect(finding.message).toContain('hardcoding it breaks dark.');
  });

  it('leaves alone what a second rule takes care of', async () => {
    const theme = ':root { --primary: #2255ee; --ring: #dddddd; --text: #111111 } .dark { --primary: #88aaff; --ring: #333333; --text: #eeeeee } #t { background: #2255ee }';
    await open(`${theme} .dark #t { background: #88aaff }`, '<p id="t"></p>');
    expect(await find('background-color')).toMatchObject({ kind: 'literal', variants: null });
    await open(`${theme} .dark #t { background: #444444 }`, '<p id="t"></p>');
    const finding = await find('background-color');
    expect(finding).toMatchObject({ kind: 'literal', variants: null });
    expect(finding.message).toContain("In dark the page's own rules make it rgb(68, 68, 68), not the token.");
  });

  it('still wants a name for the property before calling a near miss one', async () => {
    await open(`${css(SHADCN)} #t { background: oklch(0.58 0.245 27.325); fill: oklch(0.147 0 0); color: oklch(0.147 0 0) }`, '<p id="t"></p>');
    expect(await find('background-color')).toMatchObject({ kind: 'untokenized' });
    expect(await find('fill')).toMatchObject({ kind: 'untokenized' });
    expect(await find('color')).toMatchObject({ kind: 'off-scale' });
  });

  describe('lengths, where being equal says much less', () => {
    const DENSITY = `:root { --space-2: 8px; --radius: 6px; --size-4: 16px; --unit: 10px; --s-3: 12px }
      .compact { --space-2: 4px; --radius: 3px; --size-4: 12px; --unit: 5px; --s-3: 8px }`;
    it.each([
      ['gap: 8px', 'gap', '--space-2'],
      ['padding: 8px', 'padding', '--space-2'],
      ['border-radius: 6px', 'border-radius', '--radius'],
      ['width: 16px', 'width', '--size-4'],
      ['width: 8px', 'width', null],
      ['height: 6px', 'height', null],
      ['border-radius: 8px', 'border-radius', null],
      ['font-size: 16px', 'font-size', null],
      // Names that say nothing, which for a colour would be enough.
      ['padding: 10px', 'padding', null],
      ['gap: 12px', 'gap', null],
      ['width: 12px', 'width', null],
    ])('%s', async (declaration, prop, locked) => {
      await open(`${DENSITY} #t { ${declaration} }`, '<p id="t"></p>');
      const finding = await find(prop);
      if (locked) expect(finding).toMatchObject({ kind: 'variant-locked', severity: 'high', tokens: [locked], variants: { wrongIn: ['compact'] } });
      else {
        expect(finding).toMatchObject({ kind: 'untokenized', severity: 'low', tokens: [] });
        expect(finding.message).toContain('Most likely a coincidence.');
      }
    });
  });
});
