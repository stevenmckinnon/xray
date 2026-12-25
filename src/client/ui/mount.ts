/**
 * Where the overlay is attached, and keeping it there.
 *
 * It hangs off the root element, not the body, which pages replace, hide and make inert.
 * What it draws is in the top layer, through a manual popover: nothing the page does to an
 * ancestor (`transform`, `filter`, `contain`, scrolling) reaches a box up there. The popover
 * is inside our shadow root, so its events never reach the page.
 *
 * The top layer is not enough on its own. A modal dialog, or an element shown full screen,
 * makes everything outside it inert, and pressing outside an auto popover closes it. All
 * three go by ancestry, so while one is open the host is moved inside it.
 */

import { bare, parentOf } from '../tokens.js';
import { focus, popoverOf } from './dom.js';

export interface Mount {
  /** Look for something open around `el` that nothing announced, as inside a shadow root. */
  notice(el: Element): void;
  /** Undo whatever `zoom` the page has around the host. */
  syncZoom(): void;
  destroy(): void;
}

export interface MountOptions {
  host: HTMLElement;
  /** The part that goes in the top layer: everything visible. */
  layer: HTMLElement;
  /** Something always on show, to test whether the pointer can reach us. */
  handle: HTMLElement;
  /** The host was moved, or put back on top of something. */
  onMove(): void;
  /** The page will not have us. */
  onLost(): void;
}

/** Put back more often than this and the page is removing us on purpose. */
const RETURNS = 60;
const RETURNS_WITHIN_MS = 1000;

/** The parts of the overlay that scroll. */
const SCROLLERS = '.body, .places, .axes, .others';

/** False where the selector is not supported, rather than throwing. */
function matches(el: Element, selector: string): boolean {
  try {
    return bare(el).matches(selector);
  } catch {
    return false;
  }
}

const parentNodeOf = (node: Node) => (node instanceof Element ? bare(node) : node).parentNode;
const isModal = (el: Element) => el instanceof HTMLDialogElement && matches(el, ':modal');
const isPopover = (el: Element) => matches(el, ':popover-open');
const isFullscreen = (el: Element) => matches(el, ':fullscreen');
const inTopLayer = (el: Element) => bare(el).isConnected && (isModal(el) || isPopover(el) || isFullscreen(el));
/** Manual popovers neither make us inert nor close when we are pressed. */
const takesUsIn = (el: Element) =>
  isModal(el) || isFullscreen(el) || (isPopover(el) && popoverOf(el) !== 'manual');

export function mountHost({ host, layer, handle, onMove, onLost }: MountOptions): Mount {
  const root = host.shadowRoot!;
  /** What the page has in the top layer, oldest first as far as we could see. */
  const opened = new Set<Element>();
  let returns: number[] = [];
  let frame = 0;
  let zoomFrame = 0;
  /** Opening or closing, and not yet seen to have finished. */
  const changing = new Set<Element>();

  const attached = () => host.isConnected && (!layer.showPopover || isPopover(layer));

  const syncZoom = () => {
    // Without `currentCSSZoom` a browser also reports rectangles in zoomed units, which
    // cancels the zoom on us. Undoing it there would break what works.
    const zoom = (host as { currentCSSZoom?: number }).currentCSSZoom;
    if (!zoom) return;
    const inverse = zoom === 1 ? '' : String(1 / zoom);
    if (layer.style.getPropertyValue('zoom') !== inverse) layer.style.setProperty('zoom', inverse);
  };

  /** Attach to `home`, above everything else. True when the pointer can reach us there. */
  const put = (home: Node): boolean => {
    if (host.parentNode !== home) Node.prototype.appendChild.call(home, host);
    if (layer.showPopover) {
      // Shown again even if it was showing: the last one shown is the one on top.
      try {
        if (isPopover(layer)) layer.hidePopover();
        layer.showPopover();
      } catch {
        // Refused while the page is halfway through showing or hiding one of its own.
        soon();
        return false;
      }
    }
    syncZoom();
    const { left, top, width, height } = handle.getBoundingClientRect();
    return layer.contains(root.elementFromPoint(left + width / 2, top + height / 2));
  };

  /** Before the next frame is drawn, so that none is drawn without us. */
  const soon = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      changing.forEach(announce);
      place();
    });
  };

  const place = () => {
    cancelAnimationFrame(frame);
    changing.clear();
    for (const { target } of opens.takeRecords()) announce(target as Element);
    for (const el of opened) if (!inTopLayer(el)) opened.delete(el);

    // Moving a node drops its focus, and hiding one drops its scroll position.
    const focused = root.activeElement;
    const scrolled = [...layer.querySelectorAll(SCROLLERS)]
      .filter((el) => el.scrollTop || el.scrollLeft)
      .map((el) => [el, el.scrollLeft, el.scrollTop] as const);

    const homes = [...opened].reverse().filter(takesUsIn).map((el) => bare(el).shadowRoot ?? el);
    // Nothing says which modal is topmost. The one we can be pressed in is.
    if (!homes.some(put)) put(document.documentElement);

    for (const [el, left, top] of scrolled) el.scrollTo({ left, top, behavior: 'instant' });
    if (focused instanceof HTMLElement && root.activeElement !== focused) focused.focus({ preventScroll: true });
    // Being shown again would otherwise fade everything in again.
    for (const animation of layer.getAnimations?.({ subtree: true }) ?? []) animation.finish();
    follow();
    onMove();
  };

  /** Note something newly open, as the newest. True when there was something to note. */
  const announce = (el: Element): boolean => {
    if (!inTopLayer(el)) return false;
    opened.delete(el);
    opened.add(el);
    return true;
  };

  const onToggle = (event: Event) => {
    const el = event.composedPath()[0];
    if (!(el instanceof Element)) return;
    if (event.type === 'beforetoggle') {
      // `toggle` comes in its own time, and could leave a frame with us hidden or underneath.
      changing.add(el);
      soon();
      return;
    }
    // Already dealt with, by the frame above or by the dialog's `open` attribute.
    if (inTopLayer(el) && [...opened].at(-1) === el && attached()) return;
    if (announce(el) || opened.has(el)) place();
  };

  const onFullscreen = () => {
    if (document.fullscreenElement) announce(document.fullscreenElement);
    place();
  };

  /** Dialogs opening and closing, anywhere in the document. */
  const opens = new MutationObserver((records) => {
    let changed = false;
    for (const { target } of records) changed = announce(target as Element) || opened.has(target as Element) || changed;
    if (changed) place();
  });

  /** Everything we hang from: losing any of it loses us, and its style may carry a zoom. */
  const above = new MutationObserver(() => {
    if (attached()) {
      if ([...opened].some((el) => !inTopLayer(el))) place();
      else {
        // Once a frame at most: probing an axis swaps classes up here many times in one.
        cancelAnimationFrame(zoomFrame);
        zoomFrame = requestAnimationFrame(() => {
          const was = layer.style.getPropertyValue('zoom');
          syncZoom();
          if (layer.style.getPropertyValue('zoom') !== was) onMove();
        });
      }
      return;
    }
    const now = performance.now();
    returns = [...returns.filter((at) => now - at < RETURNS_WITHIN_MS), now];
    if (returns.length > RETURNS) onLost();
    else if (document.documentElement) place();
  });

  /** Nodes with listeners for what a shadow boundary would keep from the document. */
  let within: Node[] = [];
  const follow = () => {
    above.disconnect();
    for (const node of within) listen(node, 'removeEventListener');
    within = [];
    for (let node: Node | null = host.parentNode; node; node = node instanceof ShadowRoot ? node.host : parentNodeOf(node)) {
      above.observe(node, { childList: true, attributes: true, attributeFilter: ['open', 'class', 'style'] });
      if (node instanceof ShadowRoot) within.push(node);
    }
    for (const node of within) listen(node, 'addEventListener');
  };
  const listen = (node: Node, method: 'addEventListener' | 'removeEventListener') => {
    for (const type of ['beforetoggle', 'toggle']) node[method](type, onToggle, true);
  };

  listen(document, 'addEventListener');
  document.addEventListener('fullscreenchange', onFullscreen);
  opens.observe(document, { subtree: true, attributes: true, attributeFilter: ['open'] });

  document.querySelectorAll('dialog[open], [popover]').forEach(announce);
  // A modal takes focus when it opens, so whatever has it is the best clue to the topmost.
  const around = (el: Element | null) => {
    const found: Element[] = [];
    for (let node = el; node; node = bare(node).assignedSlot ?? parentOf(node)) {
      if (!opened.has(node) && inTopLayer(node)) found.unshift(node);
    }
    return found;
  };
  let active = document.activeElement;
  for (let inner = active; inner; inner = bare(inner).shadowRoot?.activeElement ?? null) active = inner;
  around(active).forEach(announce);
  if (document.fullscreenElement) announce(document.fullscreenElement);
  place();

  return {
    notice(el) {
      const found = around(el);
      found.forEach(announce);
      if (found.length) place();
    },
    syncZoom,
    destroy() {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(zoomFrame);
      opens.disconnect();
      above.disconnect();
      listen(document, 'removeEventListener');
      for (const node of within) listen(node, 'removeEventListener');
      document.removeEventListener('fullscreenchange', onFullscreen);
      opened.clear();
      host.remove();
    },
  };
}
