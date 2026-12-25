/**
 * What xray takes from the page's input while it is active, what it leaves alone, and that it
 * gives everything back. Real input throughout: a click a script makes is the page's own.
 */
import type { Browser, BrowserContextOptions, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { findChromium } from './browser';

const CLIENT = fileURLToPath(new URL('../dist/client.js', import.meta.url));
const chromium = await findChromium();
const ORIGIN = 'http://xray.test/';
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

const FIXTURE = `<!doctype html>
<html><head><meta name="viewport" content="width=device-width"><style>
  :root { --bg: rgb(255, 255, 255); --fg: rgb(10, 10, 10); --line: rgb(200, 200, 200); --gap: 8px; }
  .dark { --bg: rgb(20, 20, 20); --fg: rgb(250, 250, 250); --line: rgb(60, 60, 60); }
  body { margin: 0; font: 16px/1.5 sans-serif; }
  button, input, .card { display: block; padding: 8px; margin: 4px; }
  iframe { display: block; width: 300px; height: 120px; border: 0; }
</style></head><body>
  <button class="a">one</button><button class="b">two</button><input class="field" value="text">
  BODY
</body></html>`;

interface EventsWindow {
  heard: string[];
  ran: string[];
  /** The listeners on the window and the document that are live right now, by type. */
  listeners(): string[];
  /** The ones xray added when its client loaded, before it was started. */
  idle: string[];
  frames: number;
  __xray: { start(): void; stop(): void; active: boolean };
  __xrayClient: { start(c: unknown): void };
}
type W = never;

// Each test here takes a second or so, and several times that on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

describe.skipIf(!chromium)('the page and xray sharing input, in a real browser', () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await chromium!.launch({ headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });
  afterEach(async () => {
    await page?.context().close();
  });

  const open = async (
    body = '',
    { start = true, early = '', ...options }: BrowserContextOptions & { start?: boolean; early?: string } = {},
  ) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
    page = await context.newPage();
    await page.addInitScript(() => {
      const w = window as W as EventsWindow;
      w.heard = [];
      w.ran = [];
      w.frames = 0;
      const live: { at: string; type: string; fn: unknown; capture: boolean }[] = [];
      const { addEventListener: add, removeEventListener: remove } = EventTarget.prototype;
      const nameOf = (t: unknown) => (t === window ? 'window' : t === document ? 'document' : null);
      const captures = (o: unknown) => (typeof o === 'object' && o ? !!(o as { capture?: boolean }).capture : !!o);
      const find = (at: string, type: string, fn: unknown, capture: boolean) =>
        live.findIndex((l) => l.at === at && l.type === type && l.fn === fn && l.capture === capture);
      EventTarget.prototype.addEventListener = function (type: string, fn: never, o: never) {
        const at = nameOf(this);
        if (at && find(at, type, fn, captures(o)) === -1) live.push({ at, type, fn, capture: captures(o) });
        return add.call(this, type, fn, o);
      };
      EventTarget.prototype.removeEventListener = function (type: string, fn: never, o: never) {
        const at = nameOf(this);
        const i = at ? find(at, type, fn, captures(o)) : -1;
        if (i !== -1) live.splice(i, 1);
        return remove.call(this, type, fn, o);
      };
      w.listeners = () => live.map((l) => `${l.at}:${l.type}`).sort();
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (fn) => (w.frames++, raf(fn));
    });
    await page.route(`${ORIGIN}**`, (route) =>
      new URL(route.request().url()).pathname === '/'
        ? route.fulfill({ contentType: 'text/html', body: FIXTURE.replace('BODY', () => body) })
        : route.fulfill({ contentType: 'text/html', body: '<p>elsewhere</p>' }),
    );
    await page.goto(ORIGIN);
    if (early) await page.evaluate(early);
    await page.addScriptTag({ content: readFileSync(CLIENT, 'utf8') });
    await page.evaluate(() => {
      const w = window as W as EventsWindow;
      const before = w.listeners();
      w.__xrayClient.start({ hotkeys: ['mod+shift+x'] });
      w.idle = w.listeners().filter((l) => !before.splice(before.indexOf(l) >>> 0, 1).length);
    });
    if (start) await begin();
  };
  const begin = () => page.evaluate(() => (window as W as EventsWindow).__xray.start());
  const stop = () => page.evaluate(() => (window as W as EventsWindow).__xray.stop());
  const active = () => page.evaluate(() => (window as W as EventsWindow).__xray.active);
  const tag = () => page.locator('.panel .tag').textContent();
  const state = () => page.locator('.toolbar').getAttribute('data-state');
  const ran = () => page.evaluate(() => (window as W as EventsWindow).ran);
  const heard = () => page.evaluate(() => (window as W as EventsWindow).heard.splice(0));
  /** The middle of something, for input Playwright would otherwise refuse to aim there. */
  const middle = async (selector: string): Promise<[number, number]> => {
    const b = (await page.locator(selector).boundingBox())!;
    return [b.x + b.width / 2, b.y + b.height / 2];
  };
  /** Note every one of these events that reaches a capture listener on the document. */
  const listen = (types: string[]) =>
    page.evaluate((types) => {
      const w = window as W as EventsWindow;
      for (const type of types) document.addEventListener(type, () => w.heard.push(type), true);
    }, types);

  describe('keys', () => {
    /** Closes on Escape from a capture listener on the document, which is where Radix listens. */
    const LAYER = `window.layers = 1;
      for (const type of ['keydown', 'keyup'])
        document.addEventListener(type, (e) => { heard.push(type + ':' + e.key); if (type === 'keydown' && e.key === 'Escape' && !e.defaultPrevented) layers = 0; }, true);`;
    const layers = () => page.evaluate(() => (window as W as { layers: number }).layers);
    const press = (key: string) => page.keyboard.press(key);

    it.each(['before', 'after'])('Esc unpins without closing a layer whose listener was added %s xray started', async (when) => {
      await open('', { early: when === 'before' ? LAYER : '' });
      if (when === 'after') await page.evaluate(LAYER);
      await page.click('.a');
      await press('Escape');
      expect(await state()).toBe('inspecting');
      expect(await layers()).toBe(1);
      expect(await heard()).toEqual([]);

      // Exiting is xray's as well.
      await press('Escape');
      expect(await active()).toBe(false);
      expect(await layers()).toBe(1);
      expect(await heard()).toEqual([]);

      await press('Escape');
      expect(await layers()).toBe(0);
      expect(await heard()).toEqual(['keydown:Escape', 'keyup:Escape']);
    });

    it('Esc leaves a modal dialog and a popover open until xray has gone', async () => {
      await open('<dialog><p class="card">inside</p></dialog><div popover class="pop">popover</div>', { start: false });
      const isOpen = () => page.evaluate(() => [document.querySelector('dialog')!.open, document.querySelector('.pop')!.matches(':popover-open')]);
      await page.evaluate(() => {
        document.querySelector('dialog')!.addEventListener('cancel', () => (window as W as EventsWindow).heard.push('cancel'));
        document.querySelector('dialog')!.showModal();
      });
      await begin();
      await page.click('.card');
      expect(await tag()).toBe('p.card');
      await press('Escape');
      expect(await state()).toBe('inspecting');
      await press('Escape');
      expect(await active()).toBe(false);
      expect(await isOpen()).toEqual([true, false]);
      expect(await heard()).toEqual([]);
      await press('Escape');
      expect(await isOpen()).toEqual([false, false]);

      await page.evaluate(() => (document.querySelector('.pop') as HTMLElement).showPopover());
      await begin();
      await press('Escape');
      expect(await active()).toBe(false);
      expect(await isOpen()).toEqual([false, true]);
      await press('Escape');
      expect(await isOpen()).toEqual([false, false]);
    });

    it('cannot get in front of a window listener that was there first', async () => {
      await open('', { early: `window.addEventListener('keydown', (e) => heard.push(e.key), true)` });
      await page.click('.a');
      await press('Escape');
      expect(await heard()).toEqual(['Escape']);
      expect(await state()).toBe('inspecting');
    });

    it('takes the arrows only while something is pinned, and leaves the rest to the page', async () => {
      await open('', { early: LAYER });
      await press('ArrowRight');
      expect(await heard()).toEqual(['keydown:ArrowRight', 'keyup:ArrowRight']);

      await page.click('.a');
      await press('ArrowRight');
      expect(await tag()).toBe('button.b');
      expect(await heard()).toEqual([]);
      await press('k');
      expect(await heard()).toEqual(['keydown:k', 'keyup:k']);

      await page.focus('.field');
      await press('End');
      await page.keyboard.type('s!');
      await press('ArrowLeft');
      expect(await page.inputValue('.field')).toBe('texts!');
      expect(await tag()).toBe('button.b');
      expect(await heard()).toEqual(expect.arrayContaining(['keydown:End', 'keydown:s', 'keydown:ArrowLeft']));
    });

    it('goes in with the first Tab, and leaves every other one to the page', async () => {
      await open('', { early: LAYER });
      await press('Tab');
      expect(await heard()).toEqual([]);
      await press('Tab');
      expect(await heard()).toEqual(['keydown:Tab', 'keyup:Tab']);
    });

    it('keeps its own hotkey, both to start and to exit', async () => {
      await open('', { start: false, early: LAYER });
      for (const on of [true, false]) {
        await page.keyboard.down('Control');
        await page.keyboard.down('Shift');
        await heard();
        await page.keyboard.down('X');
        expect(await active()).toBe(on);
        expect(await heard()).toEqual([]);
        for (const key of ['X', 'Shift', 'Control']) await page.keyboard.up(key);
      }
    });
  });

  describe('presses', () => {
    const PRESSES = ['click', 'pointerdown', 'pointerup', 'mousedown', 'mouseup'];

    it('keeps a press from capture listeners on the document, and gives it back after exit', async () => {
      await open();
      await listen(PRESSES);
      await page.click('.a');
      expect(await state()).toBe('pinned');
      expect(await heard()).toEqual([]);
      await stop();
      await page.click('.a');
      expect((await heard()).sort()).toEqual([...PRESSES].sort());
    });

    it('does the same for a finger', async () => {
      await open('', PHONE);
      const all = [...PRESSES, 'touchstart', 'touchend'];
      await listen(all);
      await page.tap('.a');
      expect(await state()).toBe('pinned');
      expect(await heard()).toEqual([]);
      await stop();
      await page.tap('.a');
      expect((await heard()).sort()).toEqual([...all].sort());
    });

    it('listens to nothing but its hotkey until it is started, and again once stopped', async () => {
      await open('<iframe srcdoc="<p>framed</p>"></iframe>', { start: false });
      const listeners = () => page.evaluate(() => (window as W as EventsWindow).listeners());
      expect(await page.evaluate(() => (window as W as EventsWindow).idle)).toEqual(['window:keydown']);
      // Playwright has some too, so from here it is what was there before that counts.
      const idle = await listeners();
      await begin();
      const during = await listeners();
      expect(during.length).toBeGreaterThan(idle.length + PRESSES.length);
      // A pointer to follow, and what opens and closes. No press and no key waits until then.
      const later = during.filter((l) => l.startsWith('document:') && !idle.includes(l));
      expect(later.filter((l) => /click|menu|key|down|up$|touch/.test(l))).toEqual([]);
      await stop();
      expect(await listeners()).toEqual(idle);
      await page.keyboard.press('Control+Shift+X');
      expect(await active()).toBe(true);
      await stop();
      const frames = () => page.evaluate(() => (window as W as EventsWindow).frames);
      const before = await frames();
      await page.waitForTimeout(150);
      expect(await frames()).toBe(before);
    });
  });

  describe('the release of the Esc that exits', () => {
    const listeners = () => page.evaluate(() => (window as W as EventsWindow).listeners());
    const RELEASES = `document.addEventListener('keyup', (e) => heard.push('keyup:' + e.key), true);`;

    it('is waited for by one listener, which goes with it', async () => {
      await open('', { start: false, early: RELEASES });
      const idle = await listeners();
      await begin();
      await page.keyboard.down('Escape');
      expect(await active()).toBe(false);
      expect((await listeners()).filter((l) => !idle.includes(l))).toEqual(['window:keyup']);
      // Somebody else's key is let through, and does not end the wait.
      await page.keyboard.press('k');
      await page.keyboard.up('Escape');
      expect(await heard()).toEqual(['keyup:k']);
      expect(await listeners()).toEqual(idle);
    });

    it('is given up on when it never comes, and when xray is started or stopped again', async () => {
      await open('', { start: false, early: RELEASES });
      const idle = await listeners();
      await begin();
      await page.keyboard.down('Escape');
      await expect.poll(listeners, { timeout: 3000 }).toEqual(idle);
      await page.keyboard.up('Escape');
      expect(await heard()).toEqual(['keyup:Escape']);

      await begin();
      await page.keyboard.down('Escape');
      await stop();
      expect(await listeners()).toEqual(idle);
      await page.keyboard.up('Escape');

      await begin();
      const during = await listeners();
      await page.keyboard.down('Escape');
      await begin();
      expect(await listeners()).toEqual(during);
      await stop();
      expect(await listeners()).toEqual(idle);
      await page.keyboard.up('Escape');
    });
  });

  describe('the other buttons', () => {
    const HANDLED = `<div class="card" ondblclick="ran.push('dblclick')" oncontextmenu="ran.push('contextmenu'); return false" onauxclick="ran.push('auxclick')">card</div>
      <a class="card link" href="/other">link</a>`;
    const TYPES = ['dblclick', 'contextmenu', 'auxclick'];

    it('keeps a double-click from the page', async () => {
      await open(HANDLED);
      await listen(TYPES);
      await page.dblclick('div.card');
      expect([await ran(), await heard()]).toEqual([[], []]);
      await stop();
      await page.dblclick('div.card');
      expect(await ran()).toEqual(['dblclick']);
    });

    it('keeps a right-click from the page, and leaves the browser its menu', async () => {
      // On the window and before xray, so that it sees the event and what became of it.
      await open(HANDLED, { early: `window.addEventListener('contextmenu', (e) => (window.menu = e), true)` });
      await listen(TYPES);
      await page.click('div.card', { button: 'right' });
      expect([await ran(), await heard()]).toEqual([[], []]);
      expect(await state()).toBe('inspecting');
      const prevented = () => page.evaluate(() => (window as W as { menu: Event }).menu.defaultPrevented);
      expect(await prevented()).toBe(false);
      await page.click('.toolbar .name', { button: 'right' });
      expect(await prevented()).toBe(false);
      await stop();
      await page.click('div.card', { button: 'right' });
      expect(await ran()).toContain('contextmenu');
      expect(await prevented()).toBe(true);
    });

    it('keeps a middle-click from the page, and opens no tab', async () => {
      await open(HANDLED);
      await listen(TYPES);
      await page.click('div.card', { button: 'middle' });
      expect([await ran(), await heard()]).toEqual([[], []]);
      await page.click('.link', { button: 'middle' });
      await page.waitForTimeout(200);
      expect(page.context().pages().length).toBe(1);
      expect(await state()).toBe('inspecting');
      await stop();
      await page.click('div.card', { button: 'middle' });
      expect(await ran()).toEqual(['auxclick']);
    });
  });

  describe('disabled controls', () => {
    const DISABLED = `<button disabled class="off">off</button><input disabled class="out" value="out">
      <fieldset disabled><button class="held">held</button><p class="card">text</p></fieldset>
      <button disabled class="rich"><b>bold</b></button>`;
    const CASES = [
      ['.off', 'button.off'], ['.out', 'input.out'], ['.held', 'button.held'], ['.rich b', 'b'],
      ['fieldset .card', 'p.card'], // not a control, so it is clicked like anything else
    ] as const;

    it.each(['mouse', 'finger'])('pin like any other element, once, with a %s', async (input) => {
      await open(DISABLED, input === 'finger' ? PHONE : {});
      for (const [selector, name] of CASES) {
        const at = await middle(selector);
        const press = () => (input === 'finger' ? page.touchscreen.tap(...at) : page.mouse.click(...at));
        await press();
        expect(await state(), selector).toBe('pinned');
        expect(await tag(), selector).toBe(name);
        // Pressing it again lets go, which a press counted twice would already have done.
        await press();
        expect(await state(), selector).toBe('inspecting');
        // Its panel would be over the next one.
        await stop();
        await begin();
      }
      await page.locator('.a')[input === 'finger' ? 'tap' : 'click']();
      expect(await tag()).toBe('button.a');
    });

    it('are left alone by the other buttons, and by a press that ends elsewhere', async () => {
      await open(DISABLED);
      const at = await middle('.off');
      await page.mouse.click(...at, { button: 'right' });
      await page.mouse.click(...at, { button: 'middle' });
      expect(await state()).toBe('inspecting');
      await page.mouse.move(...at);
      await page.mouse.down();
      await page.mouse.move(1200, 700);
      await page.mouse.up();
      // The browser sends a click to what the two places have in common.
      expect(await tag()).toBe('html');
    });
  });

  describe('what the page does to itself', () => {
    it('clicks, opens and downloads as if xray were not there', async () => {
      await open(`<button class="own" onclick="ran.push('click')">own</button><input type="file" class="picker"><a class="save" download="a.txt" href="data:text/plain,a">save</a>`);
      await listen(['click']);
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        // Asking for a file needs a gesture, which a script run this way counts as.
        page.locator('.picker').evaluate((el) => (el as HTMLElement).click()),
      ]);
      expect(chooser).toBeTruthy();
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.evaluate(() => (document.querySelector('.save') as HTMLElement).click()),
      ]);
      expect(download.suggestedFilename()).toBe('a.txt');
      await page.evaluate(() => (document.querySelector('.own') as HTMLElement).click());
      expect(await ran()).toEqual(['click']);
      expect(await heard()).toEqual(['click', 'click', 'click']);
      expect(await state()).toBe('inspecting');
      expect(await page.locator('.panel').isVisible()).toBe(false);
    });

    it('leaves a pin where it was, and sends its own keys', async () => {
      await open(`<button class="own" onclick="ran.push('click')">own</button>`);
      await listen(['keydown', 'pointerdown']);
      await page.click('.a');
      await page.evaluate(() => {
        const own = document.querySelector<HTMLElement>('.own')!;
        own.click();
        own.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        own.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(await ran()).toEqual(['click']);
      expect(await heard()).toEqual(['pointerdown', 'keydown']);
      expect(await tag()).toBe('button.a');
      expect(await state()).toBe('pinned');
    });
  });

  describe('pin() and unpin()', () => {
    const pin = (what: string) => page.evaluate(`__xray.pin(${what})`);
    const unpin = () => page.evaluate('__xray.unpin()');

    it('pins as a click would, and steps on from there', async () => {
      await open();
      await pin(`document.querySelector('.a')`);
      expect([await state(), await tag()]).toEqual(['pinned', 'button.a']);
      await page.keyboard.press('ArrowRight');
      expect(await tag()).toBe('button.b');
      // Where a click on what is pinned lets it go, asking for it twice does not.
      await pin(`document.querySelector('.b')`);
      expect([await state(), await tag()]).toEqual(['pinned', 'button.b']);
      await unpin();
      expect([await state(), await active()]).toEqual(['inspecting', true]);
      await unpin();
      expect([await state(), await active()]).toEqual(['inspecting', true]);
    });

    it('starts xray when it is not active', async () => {
      await open('', { start: false });
      await unpin();
      expect(await active()).toBe(false);
      await pin(`document.querySelector('.a')`);
      expect([await active(), await state(), await tag()]).toEqual([true, 'pinned', 'button.a']);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      expect(await active()).toBe(false);
    });

    it('does nothing, and does not throw, for what cannot be pinned', async () => {
      const NOT_OURS = [
        'null', 'undefined', '"button"', '{}', 'document', 'document.body.firstChild', 'document.createElement("p")',
        'new DOMParser().parseFromString("<p>elsewhere", "text/html").querySelector("p")',
        'document.querySelector("nextjs-portal")',
      ];
      await open('<nextjs-portal></nextjs-portal>', { start: false });
      for (const what of NOT_OURS) {
        await pin(what);
        expect(await active(), what).toBe(false);
      }
      await begin();
      await page.click('.a');
      const ours = `document.querySelector('[data-xray]')`;
      for (const what of [...NOT_OURS, ours, `${ours}.shadowRoot.querySelector('.toolbar')`]) {
        await pin(what);
        expect([await state(), await tag()], what).toEqual(['pinned', 'button.a']);
      }
    });
  });

  describe('frames', () => {
    const BUTTON = `<body style='margin:0'><button onclick='parent.ran.push(&quot;framed&quot;)' style='width:100%;height:100vh'>framed</button>`;
    const FRAME = `<iframe class="f" srcdoc="${BUTTON}"></iframe>`;
    const shields = () =>
      page.evaluate(() =>
        [...document.querySelector('[data-xray="overlay"]')!.shadowRoot!.querySelectorAll('.shield')].map((el) => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return { x, y, width, height };
        }),
      );
    /** Two frames: one for the shields to be moved in, one to be sure of it. */
    const painted = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const covered = async (selector = '.f') => {
      await painted();
      expect(await shields()).toEqual([await page.locator(selector).boundingBox()]);
    };

    it.each(['mouse', 'finger'])('is pinned as an element, and does not run, with a %s', async (input) => {
      await open(FRAME, input === 'finger' ? PHONE : {});
      await covered();
      const at = await middle('.f');
      await (input === 'finger' ? page.touchscreen.tap(...at) : page.mouse.click(...at));
      expect(await tag()).toBe('iframe.f');
      expect(await ran()).toEqual([]);
      // The keyboard is still here.
      await page.keyboard.press('ArrowLeft');
      expect(await tag()).toBe('input.field');
      await page.keyboard.press('Escape');
      expect(await state()).toBe('inspecting');
      await page.keyboard.press('Escape');
      expect(await active()).toBe(false);
      expect(await page.locator('[data-xray]').count()).toBe(0);
      await page.mouse.click(...at);
      expect(await ran()).toEqual(['framed']);
    });

    it('is followed through scrolling, resizing, moving, arriving and leaving', async () => {
      await open(`<div class="scroller" style="height:200px;overflow:auto">${FRAME}<div style="height:600px"></div></div><div style="height:3000px"></div>`);
      await covered();
      await page.evaluate(() => scrollTo(0, 90));
      await covered();
      await page.locator('.scroller').evaluate((el) => (el.scrollTop = 40));
      await covered();
      await page.setViewportSize({ width: 900, height: 500 });
      await covered();
      await page.locator('.f').evaluate((el) => ((el as HTMLElement).style.cssText = 'width:50%;height:80px;margin-left:33px'));
      await covered();
      // Nothing says that a stylesheet of the page's is moving something.
      await page.locator('.f').evaluate((el) => el.animate({ transform: ['none', 'translateX(40px)'] }, { duration: 60, fill: 'forwards' }).finished.then(() => {}));
      await covered();

      await page.locator('.f').evaluate((el) => ((el as HTMLElement).style.display = 'none'));
      await painted();
      expect(await shields()).toEqual([]);
      await page.locator('.f').evaluate((el) => {
        el.remove();
        document.body.prepend(Object.assign(document.createElement('iframe'), { className: 'late' }));
      });
      await covered('.late');
    });

    it('gives way to whatever the page has in front of it', async () => {
      await open(`<div style="position:relative">${FRAME}<div class="card over" style="position:absolute;left:0;top:0">over</div>
        <button disabled class="off" style="position:absolute;left:100px;top:0">off</button></div>`);
      for (const [selector, name] of [['.over', 'div.card.over'], ['.off', 'button.off'], ['.f', 'iframe.f']] as const) {
        const at = await middle(selector);
        await page.mouse.move(...at);
        await painted();
        expect(await tag()).toBe(name);
        await page.mouse.click(...at);
        expect(await tag()).toBe(name);
        expect(await state()).toBe('pinned');
        // Its panel would be over the next one.
        await stop();
        await begin();
      }
    });

    it('gives the keyboard back when a frame had it already', async () => {
      await open(FRAME);
      await page.locator('.f').evaluate((el) => (el as HTMLIFrameElement).contentDocument!.querySelector('button')!.focus());
      expect(await page.evaluate(() => document.activeElement!.className)).toBe('f');
      await page.click('.a');
      await page.keyboard.press('Escape');
      expect(await state()).toBe('inspecting');
    });

    it('is covered inside a shadow root too', async () => {
      await open(`<x-host></x-host><script>document.querySelector('x-host').attachShadow({ mode: 'open' }).innerHTML = ${JSON.stringify(FRAME)};</script>`);
      await page.locator('.toolbar[data-scan="done"]').waitFor();
      await covered();
      await page.mouse.click(...(await middle('.f')));
      expect(await tag()).toBe('iframe.f');
      expect(await ran()).toEqual([]);
    });

    it('is covered in place under a transform and a zoom, and inside a modal dialog', async () => {
      await open(`<div class="home">${FRAME}</div><dialog style="padding:20px"></dialog>`);
      await page.evaluate(() => (document.documentElement.style.transform = 'translate(30px, 20px)'));
      await covered();
      await page.evaluate(() => document.documentElement.style.setProperty('zoom', '1.5'));
      await covered();
      await page.evaluate(() => {
        document.querySelector('dialog')!.append(document.querySelector('.f')!);
        document.querySelector('dialog')!.showModal();
      });
      await covered();
      await page.mouse.click(...(await middle('.f')));
      expect(await tag()).toBe('iframe.f');
      expect(await ran()).toEqual([]);
      await page.keyboard.press('Escape');
      expect(await state()).toBe('inspecting');
      expect(await page.evaluate(() => document.querySelector('dialog')!.open)).toBe(true);
    });

    it('leaves a frame that belongs to a dev server alone', async () => {
      await open(`<nuxt-devtools-frame>${FRAME}</nuxt-devtools-frame>`);
      await painted();
      expect(await shields()).toEqual([]);
      await page.mouse.click(...(await middle('.f')));
      expect(await ran()).toEqual(['framed']);
      expect(await state()).toBe('inspecting');
    });
  });

  describe('touch targets', () => {
    /** Every control with less than 44 by 44 CSS px that answers to a finger, across and down its middle. */
    const small = async () => {
      const count = await page.locator('[data-xray] button').count();
      const out: string[] = [];
      for (let i = 0; i < count; i++) {
        const control = page.locator('[data-xray] button').nth(i);
        if (!(await control.isVisible())) continue;
        const size = await control.evaluate((el) => {
          el.scrollIntoView({ block: 'center', inline: 'center' });
          const root = el.getRootNode() as ShadowRoot;
          // Where the list stands is another test's business. This is about its own controls.
          root.querySelector<HTMLElement>('.toolbar')!.style.visibility = el.closest('.list') ? 'hidden' : '';
          const { left, top, width, height } = el.getBoundingClientRect();
          const answers = (x: number, y: number) => el.contains(root.elementFromPoint(x, y));
          const run = (length: number, at: (d: number) => boolean) => {
            let n = 0;
            for (let d = 0.5; d < length; d++) n += Number(at(d));
            return n;
          };
          // Hit testing goes by whole pixels, so an edge between two can cost one.
          if (Math.min(width, height) < 44) return { across: Math.floor(width), down: Math.floor(height) };
          return {
            across: run(width, (d) => answers(left + d, top + height / 2)),
            down: run(height, (d) => answers(left + width / 2, top + d)),
          };
        });
        if (size.across < 43 || size.down < 43) out.push(`${await control.getAttribute('data-key')} ${size.across}x${size.down}`);
      }
      await page.locator('.toolbar').evaluate((el) => (el.style.visibility = ''));
      return out;
    };

    const FINDINGS = `<style>
        [data-density='high'] { --space-1: 4px; --space-2: 8px; --space-3: 12px; }
        [data-density='medium'] { --space-1: 8px; --space-2: 16px; --space-3: 24px; }
        :root { --also: 8px; --too: 8px; }
        .bad { padding: 8px; margin: 0; color: rgb(10, 10, 10); background-color: var(--bg); }
      </style><section class="dark" data-density="medium"><p class="bad" data-xray-src="src/components/ui/Card.tsx:12:5">bad</p><p class="bad" data-xray-src="src/A.tsx:1:1">bad</p></section>`;

    it.each([[320, 568], [390, 844], [768, 1024]])('are at least 44px both ways on a %i by %i screen', async (width, height) => {
      await open(FINDINGS, { ...PHONE, viewport: { width, height } });
      await page.locator('.toolbar[data-scan="done"]').waitFor();
      // A page that is never still, which is what it takes to be offered a rescan.
      await page.evaluate(() => {
        const extra = Object.assign(document.createElement('div'), { hidden: true });
        setInterval(() => (extra.isConnected ? extra.remove() : document.body.append(extra)), 50);
      });
      await page.locator('.toolbar .rescan').waitFor();
      expect(await small()).toEqual([]);

      await page.locator('.bad').first().tap();
      for (const key of ['.more:not(.settle)', '.settle']) await page.locator(`${key}[aria-expanded="false"]`).first().tap();
      expect(await page.locator('.others button').count()).toBeGreaterThan(0);
      expect(await small()).toEqual([]);
      const bar = (await page.locator('.toolbar').boundingBox())!;
      const panel = (await page.locator('.panel').boundingBox())!;
      for (const b of [bar, panel]) expect([b.x >= 0, b.x + b.width <= width]).toEqual([true, true]);
      expect(panel.y + panel.height).toBeLessThanOrEqual(bar.y);
      // Nothing runs off the side, and the name of the element has not been squeezed out.
      expect(await page.locator('.head').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect((await page.locator('.panel .tag').boundingBox())!.height).toBeLessThan(24);

      await page.locator('.close').tap();
      await page.locator('.totals').tap();
      await page.locator('.entry').first().waitFor();
      expect(await small()).toEqual([]);
      await page.locator('.entry').first().tap();
      expect(await small()).toEqual([]); // with the way back to the list, where that is offered
    }, 20_000);

    /** `count` hardcoded values that are each a token of the theme, on a page that shows `theme`. */
    const locked = (count: number, theme: string) => {
      const props = ['color', 'background-color', 'border-top-color', 'outline-color', 'text-decoration-color'].slice(0, count);
      const names = ['--foreground', '--background', '--border', '--outline', '--primary'];
      const tokens = (l: number) => names.map((name, i) => `${name}: 210 90% ${l + i * 7}%;`).join(' ');
      return `<style>:root { ${tokens(15)} --surface: 210 90% 22%; } .dark { ${tokens(60)} --surface: 210 90% 67%; }
        .bad { margin: 0; border-top-style: solid; ${props.map((prop, i) => `${prop}: hsl(210 90% ${15 + i * 7}%);`).join(' ')} }
        ${names.map((name, i) => `.u${i} { color: hsl(var(${name})); }`).join(' ')} .us { color: hsl(var(--surface)); }
      </style><section class="${theme}"><p class="bad" data-xray-src="src/A.tsx:1:1">bad</p></section>`;
    };
    it.each([1, 2, 5].flatMap((count) => [['', count], ['dark', count]] as [string, number][]))(
      'are at least 44px both ways, seen from "%s", with %i locked findings',
      async (theme, count) => {
        await open(locked(count, theme), PHONE);
        await page.locator('.bad').tap();
        expect(await page.locator('.finding[data-severity="high"]').count()).toBe(count);
        expect(await page.locator('.finding[data-severity="high"] .variants').count()).toBe(count);
        expect(await page.locator('.token .copy').first().getAttribute('aria-label')).toMatch(/^Copy hsl\(var\(/);
        expect(await small()).toEqual([]);
        for (const more of await page.locator('.more[aria-expanded="false"]').all()) await more.tap();
        expect(await small()).toEqual([]);
      },
      20_000,
    );
  });
});
