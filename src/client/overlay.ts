/** The overlay: an outline, a findings panel and a toolbar, all in one shadow root. */

import type { ElementReport, Finding } from './analyse.js';
import { fitPanel, placeSheet, type Side, type Size } from './placement.js';
import { activeVariant, applyVariant, clearVariant, parentOf, type Axis, type TokenResolver } from './tokens.js';
import { copyText } from './ui/clipboard.js';
import { button, h } from './ui/dom.js';
import { openInEditor } from './ui/editor.js';
import { stepFrom, type Step } from './ui/navigate.js';
import { renderError, renderPanel, tally, type AxisView, type PanelActions } from './ui/panel.js';
import { CSS as STYLES } from './ui/styles.js';

const MARGIN = 12;
/** Gap between the bottom sheet, the toolbar and the tapped element. */
const SHEET_GAP = 8;
const SHEET_BELOW = 480;
const CONFIRM_MS = 1600;

/** Keeps the toolbar's own clicks and focus changes from reaching the page's listeners. */
const CONTAINED = [
  'click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup',
  'touchstart', 'touchend', 'keydown', 'keyup', 'focusin', 'focusout',
];

export interface OverlayHost {
  show(report: ElementReport, el: Element, pinned: boolean): void;
  /** Follow an element that moved, without re-analysing or re-rendering it. */
  reposition(el: Element): void;
  /** Something went wrong analysing this element; say so instead of vanishing. */
  showError(message: string, el: Element, pinned: boolean): void;
  hide(): void;
  /** Move keyboard focus into the panel. False when there is no panel to enter. */
  focusPanel(): boolean;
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
  onExit(): void;
}

export function createOverlay(options: OverlayOptions): OverlayHost {
  const host = document.createElement('div');
  host.setAttribute('data-xray', 'overlay');
  // Out of flow, so a page whose body is a flex or grid container gains no gap.
  // Inline and important, so no `div { ... }` rule of the page's can undo it. Not
  // `fixed`: that would open a stacking context and trap the z-indexes inside it.
  host.style.cssText = ['all:initial', 'position:absolute', 'left:0', 'top:0', 'width:0', 'height:0']
    .map((d) => `${d} !important`)
    .join(';');
  const root = host.attachShadow({ mode: 'open' });
  adoptStyles(root);

  const box = h('div', { class: 'box', hidden: true, 'aria-hidden': 'true' });
  const panel = h('div', { class: 'panel', role: 'region', 'aria-label': 'xray findings', hidden: true });
  const state = h('span', { class: 'state' });
  const hint = h('span', { class: 'hint' });
  const toolbar = h(
    'div',
    { class: 'toolbar', role: 'region', 'aria-label': 'xray' },
    h('span', { class: 'name' }, 'xray'),
    state,
    hint,
    h('kbd', {}, options.exitKey),
    button({ key: 'exit', 'aria-label': 'Exit xray' }, () => options.onExit(), 'Exit'),
  );
  const live = h('div', { class: 'live', role: 'status' });
  root.append(box, panel, toolbar, live);

  const contain = (event: Event) => event.stopPropagation();
  for (const type of CONTAINED) host.addEventListener(type, contain, { passive: true });

  document.body.appendChild(host);

  /** Disclosures the person opened, kept while they stay on one element. */
  const open = new Set<string>();
  /** Who last owned each axis. See `axesFor`. */
  const owners = new Map<string, HTMLElement>();
  const timers = new Set<number>();
  let touch = !matchMedia('(any-pointer: fine)').matches;
  let shown: Element | null = null;
  let returnFocus: HTMLElement | null = null;

  // ------------------------------------------------------------------ geometry

  /** Natural size at the current cap, measured once per render rather than per scroll. */
  let size: Size = { width: 0, height: 0 };
  let at: { left: number; top: number; height: number; side: Side } | null = null;
  let isSheet = false;

  /**
   * Not `innerWidth` alone: that includes the scrollbar, and on a phone it grows to
   * fit whatever overflows the page, which made a 390px screen claim to be wider.
   */
  const viewportWidth = () =>
    Math.min(window.innerWidth, document.documentElement.clientWidth || window.innerWidth);

  /** The part of the viewport the toolbar does not occupy. */
  const area = (): Size => ({
    width: viewportWidth(),
    height: Math.max(0, toolbar.getBoundingClientRect().top),
  });

  const measure = () => {
    isSheet = viewportWidth() < SHEET_BELOW;
    const layout = isSheet ? 'sheet' : 'panel';
    panel.dataset.layout = layout;
    toolbar.dataset.layout = layout;
    // Cap before measuring, so the panel never dominates the page.
    const { height } = area();
    const cap = isSheet
      ? Math.min(height * 0.68, height - SHEET_GAP * 2)
      : Math.min(window.innerHeight * 0.7, height - MARGIN * 2);
    panel.style.maxHeight = `${Math.max(0, cap)}px`;
    size = { width: panel.offsetWidth, height: panel.offsetHeight };
  };

  const move = (next: NonNullable<typeof at>) => {
    at = next;
    panel.style.maxHeight = `${next.height}px`;
    panel.style.transform = `translate3d(${Math.round(next.left)}px, ${Math.round(next.top)}px, 0)`;
  };

  const place = (rect: DOMRect) => {
    const viewport = area();
    if (isSheet) {
      const sheet = placeSheet(rect, size.height, viewport.height, SHEET_GAP);
      move({ left: (viewport.width - size.width) / 2, side: 'below', ...sheet });
    } else {
      move(fitPanel(rect, size, viewport, MARGIN));
    }
  };

  const outline = (rect: DOMRect, glide: boolean) => {
    // Never glide out of hiding: the outline would fly in from wherever it was last.
    box.classList.toggle('glide', glide && !box.hidden);
    box.hidden = false;
    box.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
  };

  /**
   * A disclosure opened or closed. Grow away from the element and keep the edge
   * nearest it still, so the button under the pointer does not run off with it.
   */
  const resized = () => {
    if (!at || !shown) return;
    const previous = { ...at, bottom: at.top + panel.offsetHeight };
    measure();
    if (isSheet) return place(shown.getBoundingClientRect());
    if (previous.side === 'above') {
      const height = Math.min(size.height, previous.bottom - MARGIN);
      return move({ ...previous, height, top: previous.bottom - height });
    }
    const room = area().height - MARGIN - previous.top;
    if (size.height <= room || room >= 280) return move({ ...previous, height: Math.min(size.height, room) });
    move({ ...previous, height: size.height, top: Math.max(MARGIN, area().height - MARGIN - size.height) });
  };

  // ------------------------------------------------------------------ actions

  const announce = (message: string) => {
    live.textContent = message;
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

  // ------------------------------------------------------------------ axes

  /**
   * The element carrying an axis, remembering the last one that did.
   *
   * Switching to the base variant removes the class that made its owner findable,
   * so the switch would otherwise disappear the moment it was used and leave no
   * way back.
   */
  const ownerOf = (el: Element, axis: Axis): HTMLElement | null => {
    const owner = options.resolver().axisOwner(el, axis);
    if (owner) {
      owners.set(axis.name, owner);
      return owner;
    }
    const last = owners.get(axis.name);
    if (!last) return null;
    for (let node: Element | null = el; node; node = parentOf(node)) if (node === last) return last;
    return null;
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

  const flip = (el: Element, name: string, raw: string): boolean => {
    const resolver = options.resolver();
    const axis = resolver.axes.find((a) => a.name === name);
    const variant = axis?.variants.find((v) => v.raw === raw);
    if (!axis || !variant) return false;
    if (resolver.flip(el, axis, variant)) return true;
    const owner = ownerOf(el, axis);
    if (!owner) return false;
    for (const other of axis.variants) clearVariant(owner, other);
    applyVariant(owner, variant);
    resolver.invalidate();
    return true;
  };

  // ------------------------------------------------------------------ rendering

  const setState = (pinned: boolean) => {
    toolbar.dataset.input = touch ? 'touch' : 'mouse';
    toolbar.dataset.state = pinned ? 'pinned' : 'inspecting';
    state.textContent = pinned ? 'Pinned' : 'Inspecting';
    hint.textContent = touch
      ? pinned
        ? 'Tap another element'
        : 'Tap an element'
      : pinned
        ? 'Arrow keys to move, Esc to unpin'
        : 'Click an element to pin it';
    panel.dataset.pinned = String(pinned);
    box.dataset.pinned = String(pinned);
  };

  /** Swap the panel's contents, keeping focus, scroll and open disclosures where they make sense. */
  const fill = (el: Element, pinned: boolean, build: () => Node[]) => {
    const same = el === shown;
    if (!same) open.clear();
    const scroll = same ? (panel.querySelector('.body')?.scrollTop ?? 0) : 0;
    const sideways = panel.querySelector('.axes')?.scrollLeft ?? 0;
    const focused = panel.contains(root.activeElement)
      ? (root.activeElement as HTMLElement).dataset.key
      : undefined;

    shown = el;
    setState(pinned);
    panel.replaceChildren(...build());
    panel.hidden = false;
    // Everything is written; now read once, then write positions.
    measure();
    const rect = el.getBoundingClientRect();
    outline(rect, true);
    place(rect);
    if (scroll) panel.querySelector('.body')!.scrollTop = scroll;
    if (sideways) panel.querySelector('.axes')?.scrollTo(sideways, 0);

    if (focused !== undefined) {
      const controls = [...panel.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      const next = controls.find((b) => b.dataset.key === focused) ?? controls[0];
      if (next) next.focus({ preventScroll: true });
      else leavePanel();
    }
  };

  /** Hand focus back to the page if the panel was holding it. */
  const leavePanel = () => {
    if (panel.contains(root.activeElement)) {
      (root.activeElement as HTMLElement).blur();
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    }
    returnFocus = null;
  };

  setState(false);
  measure();

  return {
    root,
    show(report, el, pinned) {
      fill(el, pinned, () =>
        renderPanel(
          {
            report,
            axes: axesFor(el),
            pinned,
            steps: {
              parent: pinned && !!stepFrom(el, 'parent'),
              child: pinned && !!stepFrom(el, 'child'),
              previous: pinned && !!stepFrom(el, 'previous'),
              next: pinned && !!stepFrom(el, 'next'),
            },
            open,
          },
          actions,
        ),
      );
      if (pinned) announce(`Pinned ${report.tag}. ${spoken(report.findings)}`);
    },
    showError(message, el, pinned) {
      fill(el, pinned, () => renderError(message, pinned, actions));
    },
    /**
     * Move without re-rendering.
     *
     * Scrolling changes where the element is, not what it is styled with, and
     * rebuilding would throw away the panel's own scroll position. The sheet is
     * not attached to the element, so it stays put.
     */
    reposition(el) {
      if (panel.hidden) return;
      const rect = el.getBoundingClientRect();
      outline(rect, false);
      if (!isSheet) place(rect);
    },
    hide() {
      leavePanel();
      setState(false);
      box.hidden = true;
      panel.hidden = true;
      panel.replaceChildren();
      open.clear();
      shown = null;
      at = null;
    },
    focusPanel() {
      const first = panel.hidden ? null : panel.querySelector<HTMLButtonElement>('button:not(:disabled)');
      if (!first) return false;
      const active = document.activeElement;
      returnFocus = active instanceof HTMLElement && active !== host && active !== document.body ? active : null;
      first.focus({ preventScroll: true });
      return true;
    },
    announce,
    setTouch(next) {
      if (next === touch) return;
      touch = next;
      setState(toolbar.dataset.state === 'pinned');
    },
    destroy() {
      leavePanel();
      for (const id of timers) clearTimeout(id);
      owners.clear();
      host.remove();
    },
  };
}

function spoken(findings: Finding[]): string {
  return tally(findings).map((t) => t.text).join(', ') || 'Nothing to fix';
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
