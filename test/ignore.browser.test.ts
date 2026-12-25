/** `data-xray-ignore` and the `ignore` option, in a real browser against `dist/client.js`. */
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { findChromium, openPage } from './browser';

const chromium = await findChromium();

const HTML = `<!doctype html><html><head><style>
  :root { --bg: rgb(255, 255, 255); --fg: rgb(17, 17, 17); --line: rgb(200, 200, 200); }
  .dark { --bg: rgb(17, 17, 17); --fg: rgb(238, 238, 238); --line: rgb(60, 60, 60); }
  .white { background: rgb(255, 255, 255); } .ink { color: rgb(17, 17, 17); }
</style></head><body>
  <p class="white" id="card">card</p>
  <div class="white qr" id="qr" data-xray-src="src/Qr.tsx:4:3"><b class="ink" id="in">code</b></div>
  <x-host class="google" id="host"></x-host>
  <script>
    document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML =
      '<style>.white { background: rgb(255, 255, 255) }</style><i class="white deep">deep</i>';
  </script>
</body></html>`;

describe.skipIf(!chromium)('leaving out what is deliberate', () => {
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

  const mark = (id: string, value: string | null = '') =>
    page.evaluate(([id, value]) => {
      const el = document.getElementById(id!)!;
      if (value === null) el.removeAttribute('data-xray-ignore');
      else el.setAttribute('data-xray-ignore', value!);
    }, [id, value]);

  /** The number of findings by each way of counting them, which must be one number. */
  const count = async () => {
    const recorded = await page.evaluate(async () => {
      const xray = window.__xray!;
      const [now, later] = [xray.record(), await xray.recordAsync()];
      const strip = (r: typeof now) => JSON.stringify([r.findings, r.totals, r.ignored]);
      if (strip(now) !== strip(later)) throw new Error('record() and recordAsync() disagree');
      xray.stop();
      xray.start();
      return now.findings.map((f) => f.example);
    });
    await page.locator('.toolbar[data-scan="done"]').waitFor();
    const sum = (selector: string) =>
      page.locator(`${selector} [data-verdict]`).evaluateAll((all) => all.reduce((n, el) => n + parseInt(el.textContent!, 10), 0));
    expect(await sum('.totals')).toBe(recorded.length);
    if (recorded.length) {
      await page.locator('.totals').click();
      expect(await page.locator('.entry').count()).toBeGreaterThan(0);
      expect(await sum('.sums')).toBe(recorded.length);
    }
    return recorded.sort();
  };

  it('ignores nothing by default, and a recording has no trace of the feature', async () => {
    page = await openPage(browser, HTML);
    expect(await count()).toEqual(['b.ink', 'div.white.qr', 'i.white.deep', 'p.white']);
    const [recording, diagnosed, inspected] = await page.evaluate(() => [
      window.__xray!.record(), window.__xray!.diagnose().ignored, window.__xray!.inspect(document.getElementById('qr')!).ignored,
    ] as const);
    expect(recording).not.toHaveProperty('ignored');
    expect(diagnosed).toEqual({ elements: 0, by: [] });
    expect(inspected).toBeNull();
  }, 30_000);

  it('leaves out an element with the attribute and all inside it, read live', async () => {
    page = await openPage(browser, HTML);
    await mark('qr', 'QR code must stay white');
    expect(await count()).toEqual(['i.white.deep', 'p.white']);
    const group = { by: 'data-xray-ignore', selector: null, reason: 'QR code must stay white', file: 'src/Qr.tsx', line: 4, example: 'div#qr.white.qr', elements: 1 };
    expect(await page.evaluate(() => [window.__xray!.record().ignored, window.__xray!.diagnose().ignored])).toEqual([
      { elements: 1, by: [group], files: ['src/Qr.tsx'] },
      { elements: 1, by: [group] },
    ]);
    await mark('qr', null);
    expect(await count()).toHaveLength(4);
    // What React writes for `data-xray-ignore={false}`, and what somebody may by hand.
    for (const off of ['false', ' FALSE ']) {
      await mark('qr', off);
      expect(await count(), off).toHaveLength(4);
    }
    for (const [value, reason] of [['no', 'no'], ['0', '0'], ['', null], ['True', null]] as const) {
      await mark('qr', value);
      expect(await page.evaluate(() => window.__xray!.diagnose().ignored.by.map((b) => b.reason)), value).toEqual([reason]);
    }
  }, 40_000);

  it('says how many are ignored in the toolbar and the list, whatever else there is', async () => {
    page = await openPage(browser, HTML);
    const label = () => page.locator('.totals').getAttribute('aria-label');
    await mark('qr');
    await count();
    expect(await label()).toBe('Page findings: 2 locked, 1 element ignored');
    expect(await page.locator('.totals').innerText()).not.toContain('ignored');
    expect(await page.locator('.aside').textContent()).toBe('1 element ignored.');

    await mark('card');
    await mark('host');
    await count();
    expect(await label()).toBe('Page findings: no problems found, 3 elements ignored');
    expect((await page.locator('.totals').innerText()).replace(/\s+/g, ' ')).toBe('No problems found 3 elements ignored');
    await page.locator('.totals').click();
    expect(await page.locator('.aside').innerText()).toBe('No problems found\nEvery spacing and colour value xray checked is a token. 3 elements ignored.');
    // On the smallest screen too, with room for the button that comes and goes beside it.
    await page.setViewportSize({ width: 320, height: 568 });
    await expect.poll(() => page.locator('.toolbar').evaluate((bar) => {
      const [outer, inner] = [bar, bar.querySelector('.left-out')!].map((el) => el.getBoundingClientRect());
      return inner!.width > 0 && inner!.left >= outer!.left && inner!.right <= outer!.right && inner!.bottom <= outer!.bottom && outer!.right <= innerWidth;
    })).toBe(true);

    for (const id of ['qr', 'card', 'host']) await mark(id, null);
    await count();
    expect(await label()).toBe('Page findings: 4 locked');
    expect(await page.locator('.aside').count()).toBe(0);
  }, 40_000);

  it('scans again when the attribute changes', async () => {
    page = await openPage(browser, HTML);
    await count();
    expect(await page.locator('.rescan').isVisible()).toBe(false);
    await mark('qr');
    await expect.poll(() => page.locator('.totals').textContent()).toContain('2 locked');
  }, 30_000);

  it('does the same by selector, and one that does not parse is named once and skipped', async () => {
    const warnings: string[] = [];
    page = await openPage(browser, HTML);
    page.on('console', (m) => m.type() === 'warning' && warnings.push(m.text()));
    await page.evaluate(() => {
      window.__xray!.stop();
      delete (window as { __xray?: unknown }).__xray;
      window.__xrayClient.start({ hotkeys: [], ignore: ['p..bad', '.qr', '.a, ', '.google'] });
    });
    expect(await count()).toEqual(['p.white']);
    expect(await count()).toEqual(['p.white']);
    const said = warnings.filter((w) => w.includes('`ignore` option'));
    expect(said).toHaveLength(2);
    expect(said[0]).toContain('"p..bad"');
    expect(said[1]).toContain('".a, "');
  }, 40_000);

  it('covers a shadow tree from its host, and does not match selectors inside one', async () => {
    page = await openPage(browser, HTML, [], { ignore: ['.deep'] });
    expect(await count()).toContain('i.white.deep');
    await mark('host');
    expect(await count()).not.toContain('i.white.deep');
    await mark('host', null);
    await page.evaluate(() => document.body.setAttribute('data-xray-ignore', ''));
    expect(await count()).toEqual([]);
    // Asked about a part of an ignored page, the answer is the same.
    expect(await page.evaluate(() => window.__xray!.record({ root: document.getElementById('qr')! }).findings)).toEqual([]);
  }, 40_000);

  it('measures nothing inside', async () => {
    page = await openPage(browser, HTML);
    await mark('qr');
    const touched = await page.evaluate(() => {
      const touched: string[] = [];
      const real = window.getComputedStyle;
      window.getComputedStyle = (el, pseudo) => {
        if (document.getElementById('qr')!.contains(el)) touched.push(el.id);
        return real(el, pseudo);
      };
      const { scanned } = window.__xray!.record();
      const during = touched.length;
      window.__xray!.inspect(document.getElementById('in')!);
      return { during, spyWorks: touched.length > during, scanned: scanned.elements };
    });
    // Outside it: body, p, the host and what is in its shadow.
    expect(touched).toEqual({ during: 0, spyWorks: true, scanned: 4 });
  }, 30_000);

  it('can still be inspected, and says what ignores it', async () => {
    page = await openPage(browser, HTML, [], { ignore: ['.google'] });
    await mark('qr', 'QR code must stay white');
    const seen = await page.evaluate(() => {
      const xray = window.__xray!;
      const deep = document.getElementById('host')!.shadowRoot!.querySelector('i')!;
      const [inside, shadow] = [xray.inspect(document.getElementById('in')!), xray.inspect(deep)];
      xray.start();
      xray.pin(document.getElementById('in')!);
      return { findings: inside.findings.length, inside: inside.ignored, shadow: shadow.ignored };
    });
    expect(seen.findings).toBeGreaterThan(0);
    expect(seen.inside).toEqual({ by: 'data-xray-ignore', selector: null, reason: 'QR code must stay white', on: 'div#qr.white.qr' });
    expect(seen.shadow).toEqual({ by: 'ignore option', selector: '.google', reason: null, on: 'x-host#host.google' });

    const line = page.locator('.panel .ignored');
    await line.waitFor();
    expect(await line.textContent()).toBe(
      'Ignored: data-xray-ignore on div#qr.white.qr (QR code must stay white). Not counted in totals or in xray record.',
    );
    expect(await page.locator('.panel').innerText()).toContain('locked');
    await mark('qr', null);
    // As for a class that changes, the panel catches up with the next scan.
    await line.waitFor({ state: 'detached' });
  }, 30_000);
});
