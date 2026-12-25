/**
 * The overlay on a form whose controls are called what the DOM calls things.
 *
 * A form answers for its controls before it answers for itself: with `<input name="matches">`
 * inside, `form.matches` is that input, and with `<input name="parentElement">`, walking up
 * from it never ends. The engine has the same test in `swap.browser.test.ts`. This one uses
 * the overlay as a person does.
 */
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findChromium, openPage } from './browser';

const chromium = await findChromium();

const STYLE = `<style>
  :root { --bg: rgb(255, 255, 255); --fg: rgb(17, 17, 17); --line: rgb(200, 200, 200); --space-2: 8px; }
  .dark { --bg: rgb(17, 17, 17); --fg: rgb(238, 238, 238); --line: rgb(60, 60, 60); }
  body { margin: 0; } p, label { display: block; margin: 0; height: 30px; width: 200px; }
  form { margin: 0; padding: 8px; width: 200px; }
</style>`;
const controls = (names: string[]) => names.map((name) => `<input type="hidden" name="${name}">`).join('');
const FORM = (names: string[]) => `<main>
  <p class="before">before</p>
  <form class="frm dark" tabindex="0" data-xray-src="src/Form.tsx:3:5"><label class="one">one</label><p class="two">two</p>${controls(names)}</form>
  <p class="after">after</p></main>`;
/** Open, it is in the top layer, and the overlay has to move inside it. */
const POPOVER = (names: string[]) => `<div>
  <form class="pop" popover tabindex="0"><label class="one">one</label>${controls(names)}</form></div>`;

/**
 * When to take a page for hung. Nothing waits this long unless something is wrong, and a
 * machine with ten times too much to do can take half a minute over what takes one second.
 */
const HUNG_MS = 120_000;
/** How many names go on one form. All on their own is a few hundred runs, which such a machine never finishes. */
const TOGETHER = 8;

describe.skipIf(!chromium)('a form whose controls are named after its properties', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium!.launch({ headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  /** Where things stand, in one round trip. */
  const now = (page: Page) =>
    page.evaluate(() => {
      const root = document.querySelector('[data-xray="overlay"]')?.shadowRoot;
      const text = (selector: string) => root?.querySelector(selector)?.textContent ?? null;
      const at = root?.querySelector<HTMLElement>('.box:not([hidden])')?.style.transform;
      const focus = document.activeElement;
      return [
        window.__xray!.active, root?.querySelector<HTMLElement>('.toolbar')?.dataset.state, text('.panel .tag'), at,
        text('.live'), text('.panel .error'), focus?.nodeName === undefined ? null : Element.prototype.getAttribute.call(focus, 'class'),
      ];
    });
  const press = async (page: Page, selector: string) => {
    const box = (await page.locator(selector).first().boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  const scanned = (page: Page) => page.locator('.toolbar[data-scan="done"]').waitFor();

  /** Everything there is to do to it, and what came of each step. */
  const inTheFlow = async (page: Page) => {
    const steps: unknown[] = [];
    const note = async (step: string) => steps.push([step, ...(await now(page))]);
    await page.evaluate(() => HTMLElement.prototype.focus.call(document.querySelector('.frm')));
    await page.evaluate(() => window.__xray!.start());
    await scanned(page);
    await page.mouse.move(4, 34);
    await page.locator('.panel .tag').waitFor();
    await note('hover');
    await page.mouse.click(4, 34);
    await note('pin');
    for (const key of ['ArrowDown', 'ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'ArrowLeft', 'ArrowRight', 'Tab']) {
      await page.keyboard.press(key);
      await note(key);
    }
    // Another like it arrives, and changes, which xray has to read to know that a scan is due.
    await page.evaluate(async () => {
      const bar = document.querySelector('[data-xray="overlay"]')!.shadowRoot!.querySelector<HTMLElement>('.toolbar')!;
      // Observed, because on a page this small it can be over within a frame.
      const again = new Promise<void>((resolve) => {
        new MutationObserver(() => bar.dataset.scan === 'done' && resolve()).observe(bar, { attributeFilter: ['data-scan'] });
      });
      const second = document.importNode(document.querySelector('.frm')!, true);
      document.querySelector('main')!.append(second);
      Element.prototype.setAttribute.call(second, 'class', 'other dark');
      await again;
    });
    await press(page, '.panel .chip[aria-pressed="false"]');
    await note('flip');
    await scanned(page);
    await page.keyboard.press('Escape');
    await note('unpin');
    await press(page, '.totals');
    steps.push(['list', await page.locator('.list .entry').allTextContents()]);
    await page.locator('.list .entry', { hasText: 'form.frm' }).first().click();
    await note('choose');
    await press(page, '.panel .token .copy');
    await page.locator('.live', { hasText: 'Copied' }).waitFor({ state: 'attached' });
    await note('copy');
    await page.keyboard.press('Escape');
    await note('close the list');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__xray!.pin(document.querySelector('.frm')!));
    await note('pin()');
    for (const what of ['unpin', 'exit']) {
      await page.keyboard.press('Escape');
      await note(what);
    }
    return steps;
  };

  const inAPopover = async (page: Page) => {
    const steps: unknown[] = [];
    await page.evaluate(() => {
      HTMLElement.prototype.showPopover.call(document.querySelector('.pop'));
      window.__xray!.start();
    });
    await scanned(page);
    const { x, y } = (await page.locator('.one').boundingBox())!;
    await page.mouse.click(x - 4, y + 4);
    steps.push(await now(page));
    await page.keyboard.press('ArrowDown');
    steps.push(await now(page));
    for (const _ of ['unpin', 'exit']) await page.keyboard.press('Escape');
    const open = await page.evaluate(() => Element.prototype.matches.call(document.querySelector('.pop'), ':popover-open'));
    steps.push([open, await page.locator('[data-xray]').count(), ...(await now(page))]);
    return steps;
  };

  const SCENES = { 'in the flow of the page': [FORM, inTheFlow], 'that is an open popover': [POPOVER, inAPopover] } as const;
  for (const [where, [html, use]] of Object.entries(SCENES)) {
    it(`is used like any other, ${where}`, { timeout: 300_000 }, async () => {
      const errorsOf = new WeakMap<Page, string[]>();
      const fresh = async () => {
        const page = await openPage(browser, `<!doctype html>${STYLE}`);
        errorsOf.set(page, []);
        page.on('pageerror', (error) => errorsOf.get(page)!.push(error.message));
        page.on('console', (message) => message.type() === 'error' && errorsOf.get(page)!.push(message.text()));
        page.setDefaultTimeout(HUNG_MS / 2);
        return page;
      };
      const run = async (page: Page, names: string[]): Promise<string> => {
        const errors: string[] = [];
        errorsOf.set(page, errors);
        await page.mouse.move(1200, 700);
        await page.evaluate((body) => (document.body.innerHTML = body), html(names));
        let timer: NodeJS.Timeout;
        // A page that hangs never answers, and what is wanted then is the name.
        const late = new Promise<string>((resolve) => (timer = setTimeout(() => resolve(`no answer ${errors}`), HUNG_MS)));
        const done = use(page).then(
          (steps) => JSON.stringify({ steps, errors }),
          (error: Error) => `${error.message.split('\n')[0]} ${errors}`,
        );
        const answer = await Promise.race([done, late]);
        clearTimeout(timer!);
        return answer;
      };

      const page = await fresh();
      const plain = await run(page, ['harmless']);
      expect(JSON.parse(plain).errors).toEqual([]);
      if (use === inTheFlow) {
        const steps = JSON.parse(plain).steps as [string, ...unknown[]][];
        expect(steps.map(([step, active, state, tag]) => (step === 'list' ? step : [step, active, state, tag]))).toEqual([
          ['hover', true, 'inspecting', 'form.frm.dark'],
          ['pin', true, 'pinned', 'form.frm.dark'],
          ['ArrowDown', true, 'pinned', 'label.one'],
          ['ArrowRight', true, 'pinned', 'p.two'],
          ['ArrowLeft', true, 'pinned', 'label.one'],
          ['ArrowDown', true, 'pinned', 'label.one'],
          ['ArrowUp', true, 'pinned', 'form.frm.dark'],
          ['ArrowRight', true, 'pinned', 'p.after'],
          ['ArrowLeft', true, 'pinned', 'form.frm.dark'],
          ['ArrowLeft', true, 'pinned', 'p.before'],
          ['ArrowRight', true, 'pinned', 'form.frm.dark'],
          ['Tab', true, 'pinned', 'form.frm.dark'],
          ['flip', true, 'pinned', 'form.frm'],
          ['unpin', true, 'inspecting', null],
          'list',
          ['choose', true, 'pinned', 'form.frm'],
          ['copy', true, 'pinned', 'form.frm'],
          ['close the list', true, 'pinned', 'form.frm'],
          ['pin()', true, 'pinned', 'form.frm'],
          ['unpin', true, 'inspecting', null],
          ['exit', false, null, null],
        ]);
      }

      const names = await page.evaluate(() => {
        const all = new Set<string>();
        for (let proto = HTMLFormElement.prototype; proto; proto = Object.getPrototypeOf(proto)) {
          for (const name of Object.getOwnPropertyNames(proto)) all.add(name);
        }
        return [...all];
      });
      expect(names.length).toBeGreaterThan(250);

      const wrong: string[] = [];
      const left = Array.from({ length: Math.ceil(names.length / TOGETHER) }, (_, i) => names.slice(i * TOGETHER, (i + 1) * TOGETHER));
      const work = async () => {
        let page = await fresh();
        for (let group = left.shift(); group; group = left.shift()) {
          const answer = await run(page, group);
          if (answer === plain) continue;
          // From the first thing that went differently.
          let same = 0;
          while (answer[same] === plain[same]) same++;
          wrong.push(`${group}: ...${answer.slice(answer.startsWith('{') ? Math.max(0, same - 40) : 0, same + 200)}`);
          // Now, as there is no telling whether the rest will finish in time.
          console.error(wrong.at(-1));
          // Then each by itself, for which of them it is.
          if (group.length > 1) left.unshift(...group.map((name) => [name]));
          void page.close();
          page = await fresh();
        }
        await page.close();
      };
      await Promise.all(Array.from({ length: 4 }, work));
      expect(wrong.sort()).toEqual([]);
      expect(await run(page, names)).toBe(plain);
      await page.close();
    });
  }
});
