/** The overlay: an outline, a panel for one element, a list for the page and a toolbar, all in one shadow root. */

import type { Finding } from './analyse.js';
import { fitPanel, placeList, placeSheet, type Side, type Size, type Slot } from './placement.js';
import { activeVariant, bare, BASE_VARIANT, isSchemeAxis, matchesVariant, parentOf, wearVariant, type Axis, type TokenResolver, type Variant } from './tokens.js';
import { copyText } from './ui/clipboard.js';
import { button, focus, h } from './ui/dom.js';
import { openInEditor } from './ui/editor.js';
import type { PageEntry } from './ui/findings.js';
import { renderList, renderTotals, type Scan } from './ui/list.js';
import { mountHost } from './ui/mount.js';
import { stepFrom, type Step } from './ui/navigate.js';
import { renderError, renderPanel, type AxisView, type PanelActions, type PanelView } from './ui/panel.js';
import { CSS as STYLES } from './ui/styles.js';
import { spokenCounts, tally } from './ui/verdicts.js';

const MARGIN = 12;
/** Gap between the bottom sheet, the toolbar and the tapped element. */
const SHEET_GAP = 8;
const SHEET_BELOW = 480;
/** Under this the toolbar gives the page totals a line of their own. */
const TWO_ROWS_BELOW = 820;
const LIST_WIDTH = 360;
const PANEL_WIDTH = 420;
/** Room for the list and the panel next to each other. With less, one takes the other's place. */
const TOGETHER_FROM = LIST_WIDTH + PANEL_WIDTH + MARGIN * 3;
const CONFIRM_MS = 1600;

/** Keeps the toolbar's own clicks and focus changes from reaching the page's listeners. */
const CONTAINED = [
  'click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup',
  'touchstart', 'touchend', 'keydown', 'keyup', 'focusin', 'focusout',
];

export interface OverlayHost {
  show(report: PanelView['report'], el: Element, pinned: boolean): void;
  /** Follow an element that moved, without re-analysing or re-rendering it. */
  reposition(el: Element): void;
  /** Something went wrong analysing this element; say so instead of vanishing. */
  showError(message: string, el: Element, pinned: boolean): void;
  hide(): void;
  /** Move keyboard focus into the panel. False when there is no panel to enter. */
  focusPanel(): boolean;
  /** Move keyboard focus to the page totals. */
  focusTotals(): void;
  /** Show how the page scan is getting on, or what it found. */
  setScan(scan: Scan): void;
  /** Back out of the list, or out of an element that took its place. False when there is no list. */
  back(): boolean;
  /** Let the list have an arrow, Home or End key. False when focus is not in it. */
  listKey(key: string): boolean;
  /** Whether focus is on an entry, and choosing it left the list on screen. */
  inList(): boolean;
  announce(message: string): void;
  /** Which input is in use, so the toolbar only offers what it can do. */
  setTouch(touch: boolean): void;
  destroy(): void;
  readonly root: ShadowRoot;
}

export interface OverlayOptions {
  /** A getter, because a refresh replaces the resolver while the overlay lives on. */
  resolver: () => TokenResolver;
  /** The key that exits, as the platform writes it. */
  exitKey: string;
  onFlip(): void;
  onStep(step: Step): void;
  onClose(): void;
  /** An entry in the list was chosen, and its element is in view. */
  onChoose(el: Element): void;
  onRescan(): void;
  onExit(): void;
}

export function createOverlay(options: OverlayOptions): OverlayHost {
  const host = document.createElement('div');
  host.setAttribute('data-xray', 'overlay');
  // Out of flow, so a page whose body is a flex or grid container gains no gap.
  // Inline and important, so no `div { ... }` rule of the page's can undo it. Not
  // `fixed`: that would open a stacking context and trap the z-indexes inside it.
  // `all` leaves out `direction` and `unicode-bidi`, and a page set right to left would
  // reorder the punctuation in token names. `user-select: auto` takes after the parent.
  host.style.cssText = [
    'all:initial', 'position:absolute', 'left:0', 'top:0', 'width:0', 'height:0',
    'direction:ltr', 'unicode-bidi:isolate', '-webkit-user-select:text', 'user-select:text',
  ]
    .map((d) => `${d} !important`)
    .join(';');
  const root = host.attachShadow({ mode: 'open' });
  adoptStyles(root);

  const box = h('div', { class: 'box', hidden: true, 'aria-hidden': 'true' });
  const panel = h('div', { class: 'panel', role: 'region', 'aria-label': 'xray findings', hidden: true });
  const state = h('span', { class: 'state' });
  const hint = h('span', { class: 'hint' });
  const list = h('div', { class: 'list', role: 'region', 'aria-label': 'Page findings', hidden: true });
  const totals = button({ key: 'totals', class: 'totals', 'aria-expanded': 'false' }, () => toggleList());
  const rescan = button({ key: 'rescan', class: 'rescan', title: 'The page has changed since this scan', hidden: true }, () => options.onRescan(), 'Rescan');
  const back = button({ key: 'back', class: 'back' }, () => showList(), 'Back to page findings');
  // Apart from the other live region, so a scan finishing cannot talk over "Copied".
  const scanned = h('span', { class: 'spoken', role: 'status' });
  const toolbar = h(
    'div',
    { class: 'toolbar', role: 'region', 'aria-label': 'xray' },
    h('span', { class: 'name' }, 'xray'),
    h('div', { class: 'scan' }, totals, rescan),
    state,
    hint,
    h('kbd', {}, options.exitKey),
    button({ key: 'exit', 'aria-label': 'Exit xray' }, () => options.onExit(), 'Exit'),
    scanned,
  );
  const live = h('div', { class: 'live', role: 'status' });
  const stage = h('div', { class: 'stage' }, list, panel, toolbar);
  // Without popovers it is a plain box, and the z-indexes do what they can.
  const layer = h('div', { class: 'layer', popover: 'showPopover' in HTMLElement.prototype && 'manual' }, box, stage);
  root.append(layer, live);

  const contain = (event: Event) => event.stopPropagation();
  for (const type of CONTAINED) host.addEventListener(type, contain, { passive: true });

  /** Disclosures the person opened, kept while they stay on one element. */
  const open = new Set<string>();
  /** Who last owned each axis. See `axesFor`. */
  const owners = new Map<string, HTMLElement>();
  /** Elements showing another variant because of a switch in the panel. */
  let flips: { owner: HTMLElement; axis: Axis; from: Variant; to: string }[] = [];
  const timers = new Set<number>();
  let touch = !matchMedia('(any-pointer: fine)').matches;
  let shown: Element | null = null;
  /** What the panel was last made from. See `fill`. */
  let drawn = '';
  /** Where focus was on the page before it came in here. */
  let returnFocus: HTMLElement | null = null;

  let scan: Scan = { state: 'scanning', percent: null };
  let listOpen = false;
  let pinnedNow = false;
  /** Which of the two is showing, when there is only room for one. */
  let front: 'list' | 'panel' = 'list';
  /** The entry last chosen, to put focus back on. */
  let chosen: string | null = null;

  root.addEventListener('focusin', (event) => {
    const from = (event as FocusEvent).relatedTarget;
    if (from instanceof HTMLElement && from !== host && !root.contains(from)) returnFocus = from;
  });

  // ------------------------------------------------------------------ geometry

  /** Natural size at the current cap, measured once per render rather than per scroll. */
  let size: Size = { width: 0, height: 0 };
  let at: { left: number; top: number; height: number; side: Side } | null = null;
  let isSheet = false;
  let slot: Slot | null = null;

  /** The part of the page that can be seen, as laid out, and how far it is zoomed. */
  let view = { left: 0, top: 0, width: 0, height: 0, scale: 1 };

  /**
   * Fit the stage to what can be seen. True when there is more or less room on it.
   *
   * `position: fixed` goes by the layout viewport. On a phone that grows to take in whatever
   * overflows the page, upwards and sideways, and pinching in shows only a piece of it. So the
   * panel, the list and the toolbar stand on a stage laid over the visible piece, and scaled
   * to undo the zoom: they keep their size on the glass, and always have all of it for room.
   */
  const look = (): boolean => {
    const seen = window.visualViewport;
    const { clientWidth, clientHeight } = document.documentElement;
    const before = view;
    const scale = seen?.scale ?? 1;
    view = {
      left: seen?.offsetLeft ?? 0,
      top: seen?.offsetTop ?? 0,
      // Neither counts a scrollbar, which `innerWidth` does.
      width: (seen?.width ?? Math.min(innerWidth, clientWidth || innerWidth)) * scale,
      height: (seen?.height ?? Math.min(innerHeight, clientHeight || innerHeight)) * scale,
      scale,
    };
    Object.assign(stage.style, {
      left: `${view.left}px`,
      top: `${view.top}px`,
      width: `${view.width}px`,
      height: `${view.height}px`,
      transform: scale !== 1 ? `scale(${1 / scale})` : '',
    });
    return view.width !== before.width || view.height !== before.height;
  };

  /** A rectangle on the page, as measured on the stage. */
  const onStage = ({ left, top, width, height }: DOMRect) =>
    new DOMRect((left - view.left) * view.scale, (top - view.top) * view.scale, width * view.scale, height * view.scale);

  /** The part of the stage the toolbar does not occupy, and how far down it starts. */
  const area = (): Size & { top: number } => {
    const bar = onStage(toolbar.getBoundingClientRect());
    const top = toolbar.dataset.dock === 'top' ? bar.bottom : 0;
    return { width: view.width, height: Math.max(0, top ? view.height - top : bar.top), top };
  };

  /** Placement is worked out as if the free part of the window were all of it. */
  const within = (rect: DOMRect, left: number, top: number) => ({
    left: rect.left - left,
    right: rect.right - left,
    top: rect.top - top,
    bottom: rect.bottom - top,
  });

  const together = () => view.width >= TOGETHER_FROM;
  const listShowing = () => listOpen && (together() || !pinnedNow || front === 'list');

  /** What the panel may use: all of it, or what is left beside the list. */
  const free = (): Size & { left: number; top: number } => {
    const whole = area();
    if (list.hidden || !slot || !together()) return { ...whole, left: 0 };
    const width = whole.width - LIST_WIDTH - MARGIN;
    return { ...whole, width, left: slot.side === 'left' ? LIST_WIDTH + MARGIN : 0 };
  };

  /** Show whichever of the list and the panel there is room for. */
  const arrange = () => {
    const showing = listShowing();
    list.hidden = !showing;
    panel.hidden = !shown || (showing && !together());
    // The panel is standing in for the list, so the way out of it is back.
    const instead = listOpen && !together();
    if (instead && pinnedNow) panel.querySelector('.head')?.prepend(back);
    else back.remove();
    const close = panel.querySelector<HTMLElement>('.close');
    if (close) close.hidden = instead;
    totals.setAttribute('aria-expanded', String(showing));
    const narrow = view.width < TWO_ROWS_BELOW;
    toolbar.dataset.rows = narrow ? 'two' : 'one';
    setHint();
  };

  const measure = () => {
    look();
    isSheet = view.width < SHEET_BELOW;
    const layout = isSheet ? 'sheet' : 'panel';
    panel.dataset.layout = layout;
    list.dataset.layout = layout;
    toolbar.dataset.layout = layout;
    arrange();
    if (panel.hidden) return;
    // Cap before measuring, so the panel never dominates the page.
    const { height } = area();
    const cap = isSheet
      ? Math.min(height * 0.68, height - SHEET_GAP * 2)
      : Math.min(view.height * 0.7, height - MARGIN * 2);
    panel.style.maxHeight = `${Math.max(0, cap)}px`;
    size = { width: panel.offsetWidth, height: panel.offsetHeight };
  };

  const move = (next: NonNullable<typeof at>) => {
    at = next;
    panel.style.maxHeight = `${next.height}px`;
    panel.style.transform = `translate3d(${Math.round(next.left)}px, ${Math.round(next.top)}px, 0)`;
  };

  /**
   * Put the list's bottom edge at `bottom`, and let it grow upwards from there.
   *
   * Its height now is an estimate. What is in it is not laid out until it can be seen, and
   * then turns out taller or shorter, a frame after this. Held by its top it would run down
   * under the toolbar. The percentage is of its own height, so the edge stays put.
   */
  const standList = (left: number, bottom: number, tallest: number) => {
    list.style.maxHeight = `${tallest}px`;
    list.style.transform = `translate3d(${Math.round(left)}px, calc(${Math.round(bottom)}px - 100%), 0)`;
  };

  const placeDock = (rect: DOMRect | null) => {
    if (list.hidden) return;
    const viewport = area();
    const width = list.offsetWidth;
    if (isSheet) {
      const cap = Math.max(0, Math.min(viewport.height * 0.68, viewport.height - SHEET_GAP * 2));
      list.style.maxHeight = `${cap}px`;
      const target = rect ? within(rect, 0, viewport.top) : { top: 0, bottom: 0 };
      const natural = list.offsetHeight;
      const sheet = placeSheet(target, natural, viewport.height, SHEET_GAP);
      const left = (viewport.width - width) / 2;
      const floor = viewport.height - SHEET_GAP;
      if (sheet.top + sheet.height < floor) {
        // Over the element, with the top of the screen to hang from.
        list.style.maxHeight = `${sheet.height}px`;
        list.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(viewport.top + sheet.top)}px, 0)`;
        return;
      }
      // Unless it was cut short to keep off the element, it may grow as far as the element.
      const below = floor - SHEET_GAP - target.bottom;
      const tallest = sheet.height < natural ? sheet.height : below >= natural ? Math.min(cap, below) : cap;
      standList(left, viewport.top + floor, tallest);
      return;
    }
    slot = placeList(rect && within(rect, 0, viewport.top), width, viewport, slot?.side, MARGIN);
    // A short list sits on the toolbar it was opened from.
    standList(slot.left, viewport.top + slot.top + slot.height, slot.height);
  };

  /** The rectangle the list has to keep off, if any. */
  const avoid = () => (pinnedNow && shown && hasBox(shown) ? onStage(bare(shown).getBoundingClientRect()) : null);

  const place = (on: DOMRect) => {
    const rect = onStage(on);
    placeDock(avoid());
    if (panel.hidden) return;
    const viewport = area();
    if (isSheet) {
      const sheet = placeSheet(within(rect, 0, viewport.top), size.height, viewport.height, SHEET_GAP);
      move({ left: (viewport.width - size.width) / 2, side: 'below', height: sheet.height, top: viewport.top + sheet.top });
    } else {
      const { left, top, ...room } = free();
      const placed = fitPanel(within(rect, left, top), size, room, MARGIN);
      move({ ...placed, left: placed.left + left, top: placed.top + top });
    }
  };

  /** Everything again, for a change that was not the element's: the list, the toolbar, the window. */
  const settle = () => {
    measure();
    if (!shown) return placeDock(null);
    place(bare(shown).getBoundingClientRect());
  };

  const outline = (rect: DOMRect, glide: boolean) => {
    // Never glide out of hiding: the outline would fly in from wherever it was last.
    box.classList.toggle('glide', glide && !box.hidden);
    box.hidden = !rect.width && !rect.height;
    box.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
  };

  /**
   * A disclosure opened or closed. Grow away from the element and keep the edge
   * nearest it still, so the button under the pointer does not run off with it.
   */
  const resized = () => {
    if (!at || !shown || panel.hidden) return;
    const previous = { ...at, bottom: at.top + panel.offsetHeight };
    measure();
    if (isSheet) return place(bare(shown).getBoundingClientRect());
    const { top, height: tall } = area();
    if (previous.side === 'above') {
      const height = Math.min(size.height, previous.bottom - top - MARGIN);
      return move({ ...previous, height, top: previous.bottom - height });
    }
    const floor = top + tall - MARGIN;
    const room = floor - previous.top;
    if (size.height <= room || room >= 280) return move({ ...previous, height: Math.min(size.height, room) });
    move({ ...previous, height: size.height, top: Math.max(top + MARGIN, floor - size.height) });
  };

  // ------------------------------------------------------------------ actions

  const announce = (message: string) => {
    live.textContent = message;
  };

  /**
   * Say that a pin was made or let go, before it is recorded as the one shown.
   *
   * Only when that is news. The same pin is drawn again after every refresh, theme switch and
   * scan, and saying so each time would talk over "Copied" and whatever else is being read.
   */
  const sayPin = (el: Element | null, message = '') => {
    if (el !== (pinnedNow ? shown : null)) announce(el ? message : 'Unpinned');
  };

  const later = (run: () => void) => {
    const id = setTimeout(() => {
      timers.delete(id);
      run();
    }, CONFIRM_MS) as unknown as number;
    timers.add(id);
  };

  /** Say what happened on the control itself, where the person is already looking. */
  const confirm = (target: HTMLElement, control: HTMLElement, text: string, done: boolean, reset: string) => {
    target.textContent = text;
    control.dataset.done = done ? 'yes' : 'no';
    announce(text);
    later(() => {
      // A second press inside the window restarted the message; let that one end it.
      if (target.textContent !== text) return;
      target.textContent = reset;
      delete control.dataset.done;
    });
  };

  const actions: PanelActions = {
    close: () => options.onClose(),
    step: (step) => options.onStep(step),
    flip: (name, raw) => {
      if (shown && flip(shown, name, raw)) options.onFlip();
    },
    copy: async (text, control) => {
      const label = control.lastElementChild as HTMLElement;
      const done = await copyText(text, root);
      confirm(label, control, done ? 'Copied' : 'Copy failed', done, 'Copy');
      if (done) announce(`Copied ${text}`);
    },
    openSource: async (source, control) => {
      if (await openInEditor(source)) {
        confirm(control, control, 'Sent to your editor', true, source);
        return;
      }
      const done = await copyText(source, root);
      confirm(control, control, done ? 'Could not reach your editor. Path copied' : 'Could not open or copy the path', done, source);
    },
    resized,
  };

  // ------------------------------------------------------------------ the list

  const inside = (part: HTMLElement) => part.contains(root.activeElement);
  const entries = () => [...list.querySelectorAll<HTMLButtonElement>('.entry')];
  const visible = (el: HTMLElement) => el.getClientRects().length > 0;

  /** On the entry last chosen when it is still there, or the first thing in the list. */
  const focusList = () => {
    const all = entries();
    const target = all.find((b) => b.dataset.key === chosen) ?? all[0] ?? list.querySelector<HTMLButtonElement>('button');
    target?.focus({ preventScroll: true });
    if (target) keepInView(target);
  };

  /** Scrolls the list alone. `scrollIntoView` would take the page with it. */
  const keepInView = (el: HTMLElement) => {
    const scroller = list.querySelector<HTMLElement>('.places');
    if (!scroller?.contains(el)) return;
    // The first entry of a place brings the place's heading with it.
    const top = (el.closest('.place')?.querySelector('.entry') === el ? el.closest('.place')! : el).getBoundingClientRect().top;
    const seen = scroller.getBoundingClientRect();
    const by = top < seen.top ? top - seen.top : Math.max(0, Math.min(el.getBoundingClientRect().bottom - seen.bottom + 4, top - seen.top));
    scroller.scrollTop += by * view.scale;
  };

  const markCurrent = () => {
    if (!scanEntries.size) return;
    for (const control of entries()) {
      const entry = scanEntries.get(control.dataset.key!);
      const current = pinnedNow && !!shown && !!entry?.elements.some((ref) => ref.deref() === shown);
      if (current) control.setAttribute('aria-current', 'true');
      else control.removeAttribute('aria-current');
    }
  };

  const scanEntries = new Map<string, PageEntry>();

  /** Rebuild the list, keeping its scroll position and the focused entry. */
  const fillList = () => {
    if (!listOpen) return;
    const scroll = list.querySelector('.places')?.scrollTop ?? 0;
    const focused = inside(list) ? (root.activeElement as HTMLElement).dataset.key : undefined;
    scanEntries.clear();
    if (scan.state === 'done') {
      for (const group of scan.result.groups) for (const entry of group.entries) scanEntries.set(`entry:${entry.id}`, entry);
    }
    list.replaceChildren(...renderList(scan, { close: closeList, choose, rescan: () => options.onRescan() }));
    list.querySelector('.places')!.scrollTop = scroll;
    markCurrent();
    if (focused === undefined) return;
    const again = [...list.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.dataset.key === focused);
    if (again) again.focus({ preventScroll: true });
    else focusList();
  };

  const showList = () => {
    listOpen = true;
    front = 'list';
    // Back to the usual side, rather than wherever the last element pushed it.
    if (list.hidden) slot = null;
    fillList();
    settle();
    focusList();
  };

  const closeList = () => {
    const focused = inside(list);
    listOpen = false;
    list.replaceChildren();
    scanEntries.clear();
    settle();
    if (focused) totals.focus({ preventScroll: true });
  };

  const toggleList = () => (list.hidden ? showList() : closeList());

  const choose = (entry: PageEntry) => {
    const el = entry.elements.map((ref) => ref.deref()).find((e) => e && bare(e).isConnected);
    if (!el) {
      const control = entries().find((b) => b.dataset.key === `entry:${entry.id}`);
      const props = control?.querySelector('.props');
      if (props) props.textContent = 'No longer on the page';
      announce('That element is no longer on the page');
      return;
    }
    chosen = `entry:${entry.id}`;
    const wasInList = inside(list);
    front = 'panel';
    reveal(el);
    options.onChoose(el);
    // The list may have given way to the panel, taking the focused entry with it.
    if (wasInList && list.hidden) controls()[0]?.focus({ preventScroll: true });
  };

  /** Bring an element out from wherever it is, clear of the toolbar and with room for the panel. */
  const reveal = (el: Element) => {
    toolbar.dataset.dock = 'bottom';
    if (!hasBox(el)) return;
    // Out of any scroller inside the page first, moving as little as possible.
    bare(el).scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    look();
    const { height } = area();
    const rect = onStage(bare(el).getBoundingClientRect());
    const floor = isSheet ? height * 0.45 : height - MARGIN;
    if (rect.top >= MARGIN && rect.bottom <= floor) return;
    const tall = rect.height > height * (isSheet ? 0.3 : 0.5);
    bare(el).scrollIntoView({ block: tall ? 'start' : 'center', inline: 'nearest', behavior: 'instant' });
    // The end of the page only scrolls so far. If that leaves the element under the
    // toolbar and there is room at the top, it is the toolbar that has to move.
    look();
    const at = onStage(bare(el).getBoundingClientRect());
    const bar = onStage(toolbar.getBoundingClientRect());
    if (at.bottom > bar.top && at.top > bar.height + MARGIN * 2) toolbar.dataset.dock = 'top';
  };

  const LIST_KEYS: Record<string, (at: number, last: number) => number> = {
    ArrowDown: (at, last) => Math.min(at + 1, last),
    ArrowUp: (at) => Math.max(at - 1, 0),
    Home: () => 0,
    End: (_, last) => last,
  };

  // ------------------------------------------------------------------ axes

  /**
   * The element carrying an axis: whatever does now, or the last one that did.
   *
   * Switching to the base variant removes the class that made its owner findable, so the
   * switch would otherwise disappear the moment it was used and leave no way back. And a page
   * that opens in its base variant has nothing carrying it yet, only somewhere it would go.
   */
  const ownerOf = (el: Element, axis: Axis): HTMLElement | null => {
    const owner = options.resolver().axisOwner(el, axis);
    if (owner) {
      owners.set(axis.name, owner);
      return owner;
    }
    const last = owners.get(axis.name);
    for (let node: Element | null = last ? el : null; node; node = parentOf(node)) if (node === last) return last;
    return axis.variants.some((v) => v.kind === 'base') ? options.resolver().axisHome(el, axis) : null;
  };

  const axesFor = (el: Element): AxisView[] =>
    options
      .resolver()
      .axes.filter((axis) => ownerOf(el, axis))
      .map((axis) => {
        const active = activeVariant(el, axis);
        return {
          name: axis.name,
          variants: axis.variants.map((v) => ({ label: v.label, raw: v.raw, active: v.raw === active?.raw })),
        };
      });

  /** What `owner` itself is wearing. Not what is above it, which is not ours to put back. */
  const wornBy = (owner: Element, axis: Axis) => axis.variants.find((v) => matchesVariant(owner, v)) ?? BASE_VARIANT;

  /** Forget the switches that the page has since made its own. */
  const recheck = () => {
    flips = flips.filter(({ owner, axis, to }) => wornBy(owner, axis).raw === to);
  };

  const flip = (el: Element, name: string, raw: string): boolean => {
    const resolver = options.resolver();
    const axis = resolver.axes.find((a) => a.name === name);
    const variant = axis?.variants.find((v) => v.raw === raw);
    if (!axis || !variant) return false;
    if (isSchemeAxis(axis)) return resolver.flip(el, axis, variant);
    const owner = ownerOf(el, axis);
    if (!owner) return false;
    recheck();
    const from = flips.find((f) => f.owner === owner && f.axis.name === name)?.from ?? wornBy(owner, axis);
    flips = flips.filter((f) => f.owner !== owner || f.axis.name !== name);
    owners.set(name, owner);
    wearVariant(owner, axis, variant);
    if (from.raw !== variant.raw) flips.push({ owner, axis, from, to: variant.raw });
    resolver.invalidate();
    return true;
  };

  /** Put every element that was switched here back to what the page had it in. */
  const unflip = () => {
    recheck();
    for (const { owner, axis, from } of flips.reverse()) wearVariant(owner, axis, from);
    flips = [];
  };

  // ------------------------------------------------------------------ rendering

  const setHint = () => {
    const pinned = pinnedNow && shown !== null;
    if (pinned && !hasBox(shown!)) hint.textContent = 'This element is not visible';
    else if (touch) hint.textContent = pinned ? 'Tap another element' : 'Tap an element';
    else if (!pinned) hint.textContent = 'Click an element to pin it';
    else hint.textContent = list.hidden ? 'Arrow keys to move, Esc to unpin' : 'Esc to close the list';
  };

  const setState = (pinned: boolean) => {
    toolbar.dataset.input = touch ? 'touch' : 'mouse';
    toolbar.dataset.state = pinned ? 'pinned' : 'inspecting';
    state.textContent = pinned ? 'Pinned' : 'Inspecting';
    setHint();
    panel.dataset.pinned = String(pinned);
    box.dataset.pinned = String(pinned);
  };

  /**
   * Swap the panel's contents, keeping focus, scroll and open disclosures where they make sense.
   *
   * `content` is all that the panel is made from. xray looks at the element again whenever the
   * page changes, and mostly finds what it found before. Then the controls stay as they are:
   * one replaced between a press and its release never gets the click.
   */
  const fill = (el: Element, pinned: boolean, content: string, build: () => Node[]) => {
    const same = el === shown;
    if (same && pinned === pinnedNow && content === drawn) {
      settle();
      return outline(bare(el).getBoundingClientRect(), true);
    }
    drawn = content;
    if (!same) open.clear();
    const scroll = same ? (panel.querySelector('.body')?.scrollTop ?? 0) : 0;
    const sideways = panel.querySelector('.axes')?.scrollLeft ?? 0;
    const focused = panel.contains(root.activeElement)
      ? (root.activeElement as HTMLElement).dataset.key
      : undefined;

    shown = el;
    // Pinning something else is asking to see it, so on a phone the list makes way.
    if (pinned && (!same || !pinnedNow)) front = 'panel';
    pinnedNow = pinned;
    setState(pinned);
    panel.replaceChildren(...build());
    // Everything is written; now read once, then write positions.
    measure();
    const rect = bare(el).getBoundingClientRect();
    outline(rect, true);
    place(rect);
    markCurrent();
    if (scroll) panel.querySelector('.body')!.scrollTop = scroll;
    if (sideways) panel.querySelector('.axes')?.scrollTo(sideways, 0);

    if (focused !== undefined) {
      const all = controls();
      const next = all.find((b) => b.dataset.key === focused) ?? all[0];
      if (next) next.focus({ preventScroll: true });
      else leave(panel);
    }
  };

  /** The panel's buttons that can be used now. */
  const controls = () => [...panel.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')].filter(visible);

  /** Hand focus back to the page if `part` was holding it. */
  const leave = (part: { contains(node: Node | null): boolean }) => {
    const back = returnFocus;
    if (!root.activeElement) returnFocus = null;
    else if (part.contains(root.activeElement)) {
      (root.activeElement as HTMLElement).blur();
      if (back && bare(back).isConnected) focus(back);
      returnFocus = null;
    }
  };

  const showScan = () => {
    const { name, nodes } = renderTotals(scan);
    toolbar.dataset.scan = scan.state;
    // Held at the width it had, so scanning again does not make the toolbar twitch.
    const held = scan.state === 'scanning' && totals.offsetWidth ? onStage(totals.getBoundingClientRect()) : null;
    totals.style.minWidth = held ? `${held.width}px` : '';
    totals.style.minHeight = held ? `${held.height}px` : '';
    totals.setAttribute('aria-label', name);
    // In with the last count, so that they wrap together and it never has a line to itself.
    const last = h('span', { class: 'last' }, nodes.pop(), h('span', { class: 'chevron', 'aria-hidden': 'true' }));
    totals.replaceChildren(...nodes, last);
    const offer = scan.state !== 'scanning' && !(scan.state === 'done' && !scan.stale);
    if (!offer && root.activeElement === rescan) totals.focus({ preventScroll: true });
    rescan.hidden = !offer;
  };

  let viewFrame = 0;
  /** The page was pinched, or panned while pinched, or a keyboard came up. */
  const onView = () => {
    cancelAnimationFrame(viewFrame);
    viewFrame = requestAnimationFrame(() => {
      if (look()) settle();
      if (!shown) return;
      const rect = bare(shown).getBoundingClientRect();
      outline(rect, false);
      if (!isSheet) place(rect);
    });
  };
  for (const type of ['resize', 'scroll']) window.visualViewport?.addEventListener(type, onView);

  look();
  showScan();
  setState(false);
  const mount = mountHost({
    host,
    layer,
    handle: toolbar,
    onMove() {
      settle();
      if (shown) outline(bare(shown).getBoundingClientRect(), false);
    },
    onLost: () => options.onExit(),
  });

  return {
    root,
    show(report, el, pinned) {
      mount.notice(el);
      const content = {
        report,
        axes: axesFor(el),
        pinned,
        steps: {
          parent: pinned && !!stepFrom(el, 'parent'),
          child: pinned && !!stepFrom(el, 'child'),
          previous: pinned && !!stepFrom(el, 'previous'),
          next: pinned && !!stepFrom(el, 'next'),
        },
      };
      sayPin(pinned ? el : null, `Pinned ${report.tag}. ${spoken(report.findings)}`);
      fill(el, pinned, JSON.stringify(content), () => renderPanel({ ...content, open }, actions));
    },
    showError(message, el, pinned) {
      mount.notice(el);
      sayPin(pinned ? el : null, 'Pinned. xray could not analyse this element');
      fill(el, pinned, `error: ${message}`, () => renderError(message, pinned, actions));
    },
    /**
     * Move without re-rendering.
     *
     * Scrolling changes where the element is, not what it is styled with, and
     * rebuilding would throw away the panel's own scroll position. The sheet is
     * not attached to the element, so it stays put.
     */
    reposition(el) {
      if (!shown) return;
      mount.syncZoom();
      look();
      const rect = bare(el).getBoundingClientRect();
      outline(rect, false);
      if (!isSheet) place(rect);
    },
    hide() {
      const focused = inside(panel);
      if (!focused || !listOpen) leave(panel);
      sayPin(null);
      shown = null;
      pinnedNow = false;
      at = null;
      toolbar.dataset.dock = 'bottom';
      setState(false);
      box.hidden = true;
      panel.replaceChildren();
      open.clear();
      settle();
      markCurrent();
      // It came from the list, so that is where to carry on from.
      if (focused && listOpen) focusList();
    },
    focusPanel() {
      const [first] = controls();
      first?.focus({ preventScroll: true });
      return !!first;
    },
    focusTotals() {
      totals.focus({ preventScroll: true });
    },
    setScan(next) {
      const before = scan;
      scan = next;
      // The page changing its theme is what starts most scans.
      recheck();
      // A scan reports often, and only the number it is at has changed.
      if (next.state === 'scanning' && before.state === 'scanning') {
        if (next.percent === before.percent) return;
        const { name, nodes } = renderTotals(next);
        totals.setAttribute('aria-label', name);
        totals.querySelector('.progress')?.replaceWith(...nodes);
        const summary = list.querySelector('.summary');
        if (summary) summary.textContent = nodes[0]!.textContent;
        return;
      }
      showScan();
      list.setAttribute('aria-busy', String(next.state === 'scanning'));
      if (next.state === 'scanning' && scanEntries.size) {
        // The old entries still lead somewhere, and emptying the list for the moment a
        // scan takes would lose the reader's place in it.
        list.querySelector('.notice')?.remove();
        list.querySelector('.summary')!.textContent = totals.textContent;
      } else {
        fillList();
      }
      settle();
      // Not every step of the way, and not that it went stale: just what it came to.
      if (next.state === 'done' && !(before.state === 'done' && before.result === next.result)) {
        const name = totals.getAttribute('aria-label');
        // Writing the same words again would have them read out again.
        if (scanned.textContent !== name) scanned.textContent = name;
      }
    },
    back() {
      if (!listOpen) return false;
      if (list.hidden) options.onClose();
      else closeList();
      return true;
    },
    listKey(key) {
      if (!inside(list)) return false;
      const move = LIST_KEYS[key];
      const all = entries();
      if (!move || !all.length) return false;
      const from = all.indexOf(root.activeElement as HTMLButtonElement);
      const next = all[from === -1 ? 0 : move(from, all.length - 1)]!;
      next.focus({ preventScroll: true });
      keepInView(next);
      return true;
    },
    inList: () => inside(list),
    announce,
    setTouch(next) {
      if (next === touch) return;
      touch = next;
      setState(toolbar.dataset.state === 'pinned');
    },
    destroy() {
      leave(root);
      for (const id of timers) clearTimeout(id);
      cancelAnimationFrame(viewFrame);
      for (const type of ['resize', 'scroll']) window.visualViewport?.removeEventListener(type, onView);
      unflip();
      owners.clear();
      mount.destroy();
    },
  };
}

/** False for an element that renders nothing, which has nowhere to draw an outline. */
const hasBox = (el: Element) => bare(el).getClientRects().length > 0;

function spoken(findings: Finding[]): string {
  return spokenCounts(tally(findings), 'Nothing to fix');
}

/** A constructed sheet is exempt from `style-src`, where a style element is not. */
function adoptStyles(root: ShadowRoot): void {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
    root.adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement('style');
    style.textContent = STYLES;
    root.append(style);
  }
}
