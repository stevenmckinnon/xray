/**
 * Tokens that hold `0 0% 100%` and are used as `hsl(var(--background))`, as shadcn/ui wrote
 * them for Tailwind 3. What such a token stands for is learnt from how the page uses it.
 */
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Finding } from '../src/client/analyse';
import { findChromium, openPage } from './browser';

const chromium = await findChromium();

const SHADCN = `
  :root { --background: 0 0% 100%; --foreground: 240 10% 3.9%; --primary: 221.2 83.2% 53.3%; --border: 240 5.9% 90%; --radius: .5rem }
  .dark { --background: 240 10% 3.9%; --foreground: 0 0% 98%; --primary: 217.2 91.2% 59.8%; --border: 240 3.7% 15.9% }
  .card { background-color: hsl(var(--background)); color: hsl(var(--foreground)); border: 1px solid hsl(var(--border)) }
  .btn { background-color: hsl(var(--primary) / 0.9) }`;

describe.skipIf(!chromium)('tokens that hold channels, in a real browser', () => {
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

  const open = async (css: string, attrs = '', body = '<p id="t"></p>') => {
    page = await openPage(browser, `<!doctype html><html ${attrs}><head><style>${css}</style></head><body>${body}</body></html>`);
  };
  const find = (prop: string, selector = '#t'): Promise<Finding> =>
    page.evaluate(
      ([prop, selector]) => window.__xray!.inspect(document.querySelector(selector!)!).findings.find((f) => f.prop === prop)! as Finding,
      [prop, selector],
    );
  const locked = { kind: 'variant-locked', severity: 'high', variants: { wrongIn: ['dark'] } };

  it('are what a hardcoded value is locked to', async () => {
    await open(`${SHADCN} #t { background: #fff; color: hsl(240 10% 3.9%); border: 1px solid hsl(240 5.9% 90%); outline: 2px solid hsl(221.2 83.2% 53.3%) }`);
    expect(await find('background-color')).toMatchObject({
      ...locked,
      tokens: ['--background'],
      usage: [{ token: '--background', code: 'hsl(var(--background))' }],
      message: 'rgb(255, 255, 255) is --background at base only. That token changes with dark: hardcoding it breaks dark.',
    });
    expect((await find('background-color')).variants!.values.map((v) => v.value)).toEqual(['rgb(255, 255, 255)', 'rgb(9, 9, 11)']);
    expect(await find('color')).toMatchObject({ ...locked, tokens: ['--foreground'] });
    expect(await find('border-color')).toMatchObject({ ...locked, tokens: ['--border'] });
    expect(await find('outline-color')).toMatchObject({ ...locked, tokens: ['--primary'] });
  });

  it('are read the same way with the page in dark', async () => {
    await open(`${SHADCN} #t { background: hsl(240 10% 3.9%); color: hsl(0 0% 98%) }`, 'class="dark"');
    expect(await find('background-color')).toMatchObject({ kind: 'variant-locked', tokens: ['--background'], variants: { active: 'dark', wrongIn: ['base'] } });
    expect(await find('color')).toMatchObject({ kind: 'variant-locked', tokens: ['--foreground'] });
  });

  it('follow the system colour scheme', async () => {
    await open(
      `${SHADCN.replace('.dark {', '@media (prefers-color-scheme: dark) { :root {').replace('15.9% }', '15.9% } }')} #t { background: #fff }`,
    );
    expect(await find('background-color')).toMatchObject({ ...locked, tokens: ['--background'] });
  });

  it('are tokenised where they are used, with an alpha or without', async () => {
    await open(SHADCN, '', '<p id="t" class="card"></p><p id="b" class="btn"></p>');
    expect(await find('background-color')).toMatchObject({ kind: 'tokenized', tokens: ['--background'] });
    expect(await find('color')).toMatchObject({ kind: 'tokenized', tokens: ['--foreground'] });
    expect(await find('background-color', '#b')).toMatchObject({ kind: 'tokenized', tokens: ['--primary'] });
  });

  it('do not explain the same colour with an alpha, as a whole colour does not', async () => {
    await open(`${SHADCN} #t { background: hsl(221.2 83.2% 53.3% / 0.9) }`);
    expect(await find('background-color')).toMatchObject({ kind: 'untokenized' });
    await open(`${SHADCN} :root { --primary: hsl(221.2 83.2% 53.3%) } #t { background: hsl(221.2 83.2% 53.3% / 0.9) }`);
    expect(await find('background-color')).toMatchObject({ kind: 'untokenized' });
  });

  it('are named for a near miss with code that works', async () => {
    await open(`${SHADCN} #t { background: #fefefe }`);
    expect(await find('background-color')).toMatchObject({
      kind: 'off-scale',
      nearest: { name: '--background', value: 'rgb(255, 255, 255)' },
      usage: [{ token: '--background', code: 'hsl(var(--background))' }],
    });
  });

  describe('are recognised in each shape they are used in', () => {
    const theme = (light: string, dark: string) => `:root { --bg: ${light}; --x: 1px; --y: 1px } .dark { --bg: ${dark}; --x: 2px; --y: 2px }`;
    it.each([
      ['255 255 255', '9 9 11', 'rgb(var(--bg))', 'rgb'],
      ['255, 255, 255', '9, 9, 11', 'rgb(var(--bg))', 'rgb'],
      ['255, 255, 255', '9, 9, 11', 'rgba(var(--bg), 0.5)', 'rgb'],
      ['255, 255, 255', '9, 9, 11', 'rgba(var(--bg), var(--alpha, 1))', 'rgb'],
      ['255 255 255', '9 9 11', 'rgb(var(--bg) / var(--tw-bg-opacity, 1))', 'rgb'],
      ['0 0% 100%', '240 10% 3.9%', 'hsl(var(--bg))', 'hsl'],
      ['0 0% 100%', '240 10% 3.9%', 'hsl( var( --bg )/50% )', 'hsl'],
      ['0, 0%, 100%', '240, 10%, 3.9%', 'hsla(var(--bg), 0.5)', 'hsl'],
      ['0deg 0% 100%', '240deg 10% 3.9%', 'hsl(var(--bg))', 'hsl'],
      ['1 0 0', '0.145 0 none', 'oklch(var(--bg))', 'oklch'],
      ['100% 0 0', '14.5% 0 0', 'oklch(var(--bg) / 0.5)', 'oklch'],
      ['0 100% 0%', '0 10% 90%', 'hwb(var(--bg))', 'hwb'],
    ])('%s, %s, as %s', async (light, dark, used, fn) => {
      await open(`${theme(light, dark)} .use { background-color: ${used} } #t { background: #fff }`);
      const finding = await find('background-color');
      expect(finding).toMatchObject({ ...locked, tokens: ['--bg'], usage: [{ token: '--bg', code: `${fn}(var(--bg))` }] });
      // The code it offers is code that comes to the same colour.
      await page.addStyleTag({ content: `#t { background: ${finding.usage![0]!.code} !important }` });
      expect(await page.evaluate(() => {
        const context = document.createElement('canvas').getContext('2d')!;
        context.fillStyle = getComputedStyle(document.querySelector('#t')!).backgroundColor;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data];
      })).toEqual([255, 255, 255, 255]);
    });

    it.each([
      ['a shorthand', '.use { border-left: 1px solid hsl(var(--bg)) }'],
      ['a gradient', '.use { background-image: linear-gradient(hsl(var(--bg)), red) }'],
      ['another token', ':root { --color-bg: hsl(var(--bg)) }'],
      ['a fallback', '.use { color: hsl(var(--gone, var(--bg))) }'],
      ['the token it stands in for', ':root { --alias: var(--bg) } .use { color: hsl(var(--alias)) }'],
    ])('through %s', async (_, use) => {
      await open(`${theme('0 0% 100%', '240 10% 3.9%')} ${use} #t { background: #fff }`);
      const finding = await find('background-color');
      expect(finding).toMatchObject(locked);
      expect(finding.tokens).toContain('--bg');
    });
  });

  it('are followed through a chain of fallbacks', async () => {
    await open(`${SHADCN} #t { background-color: hsl(var(--gone, var(--primary))); color: hsl(var(--gone, var(--gone-too))) }`);
    expect(await find('background-color')).toMatchObject({ kind: 'tokenized', tokens: ['--primary'] });
    expect(await find('color')).toMatchObject({ kind: 'unresolved', severity: 'high' });
  });

  describe('are left alone', () => {
    const tokens = (value: string) => `:root { --bg: ${value}; --x: 1px; --y: 1px } .dark { --bg: 0 0% 0%; --x: 2px; --y: 2px } #t { background: #fff }`;
    it.each([
      ['never used as a colour', tokens('0 0% 100%'), '.use { background-position: var(--bg) }'],
      ['used in two ways', tokens('0 0% 100%'), '.use { color: hsl(var(--bg)); fill: rgb(var(--bg)) }'],
      ['one channel of several', tokens('0 0% 100%'), '.use { color: hsl(var(--bg) 0% 100%) }'],
      ['an alpha', tokens('0 0% 100%'), '.use { color: hsl(0 0% 100% / var(--bg)) }'],
      ['the start of a relative colour', tokens('0 0% 100%'), '.use { color: hsl(from var(--bg) h s l) }'],
      ['a mix, where it is a whole colour', tokens('0 0% 100%'), '.use { color: color-mix(in srgb, var(--bg) 50%, transparent) }'],
      ['not three channels', tokens('100%'), '.use { color: hsl(var(--bg)) }'],
    ])('when %s', async (_, theme, use) => {
      await open(`${theme} ${use}`);
      expect(await find('background-color')).toMatchObject({ kind: 'untokenized', message: 'rgb(255, 255, 255) matches no colour token.' });
    });

    it('when used in two ways, one through another token, which is used in one', async () => {
      await open(`${tokens('0 0% 100%')} :root { --a: var(--bg) } .use { color: hsl(var(--a)); fill: rgb(var(--bg)) }`);
      expect(await find('background-color')).toMatchObject({ tokens: ['--a'], usage: [{ token: '--a', code: 'hsl(var(--a))' }] });
    });

    it('when what they hold in this context is a colour already', async () => {
      await open(`:root { --bg: #fff; --x: 1px; --y: 1px } .dark { --bg: #000; --x: 2px; --y: 2px } .use { color: rgb(var(--bg)) } #t { background: #fff }`);
      const finding = await find('background-color');
      expect(finding).toMatchObject({ ...locked, tokens: ['--bg'] });
      expect(finding.usage).toBeUndefined();
    });
  });

  it('does not take the output of a Tailwind 3 utility for a token', async () => {
    await open(`${SHADCN} #t { --tw-bg-opacity: 1; background-color: rgb(255 255 255 / var(--tw-bg-opacity)) }`);
    expect(await find('background-color')).toMatchObject({ ...locked, tokens: ['--background'] });
    await open(`${SHADCN} #t { --tw-bg-opacity: 1; background-color: rgb(59 130 246 / var(--tw-bg-opacity)) }`);
    expect(await find('background-color')).toMatchObject({ kind: 'untokenized' });
    await open(`${SHADCN} #t { --tw-bg-opacity: 1; background-color: hsl(var(--primary) / var(--tw-bg-opacity)) }`);
    expect(await find('background-color')).toMatchObject({ kind: 'tokenized' });
  });

  it('notices when a stylesheet starts using one', async () => {
    await open(`${SHADCN.replace('hsl(var(--background))', 'none')} #t { background: #fff }`);
    expect(await find('background-color')).toMatchObject({ kind: 'untokenized' });
    await page.addStyleTag({ content: '.late { background: hsl(var(--background)) }' });
    await page.evaluate(() => window.__xray!.refresh());
    expect(await find('background-color')).toMatchObject({ kind: 'variant-locked' });
  });
});
