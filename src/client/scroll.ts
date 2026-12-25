/**
 * Keeping the page scrolled where it is while it is briefly in another variant.
 *
 * Asking for a style does not usually lay the page out, and a page that is never laid out in
 * the other variant cannot lose its place in it. But where there is a size container or an
 * anchor, asking about any element can. If that makes a scroller shorter it is clamped, and
 * stays so once the page is long again. So it is put back, in the same task: whatever looks
 * at the scroll position looks once a frame, and finds it where it was. All there is to
 * notice is a `scroll` or `scrollend` event for a scroller that has not moved.
 */

import { native } from './cssom.js';

/** Why the page was left as it was, and whether that is still a reason to. */
export interface Hold {
  why: string;
  /** It ends without anybody doing anything about it. */
  passes: boolean;
  stands(): boolean;
}

/** What to do when the page is itself again: put back what moved. False if something would not go. */
type PutBack = () => boolean;

/** Scrollers that are on their way somewhere. */
let moving = new WeakMap<Element, number>();
/** For a browser without `scrollend`, how long after a `scroll` it can still be moving. */
const AT_REST_AFTER = 250;

const scrollerOf = (event: Event): Element | null => (event.target instanceof Element ? event.target : document.scrollingElement);

const onScroll = (event: Event): void => {
  const el = scrollerOf(event);
  if (el) moving.set(el, performance.now());
};
const onScrollEnd = (event: Event): void => {
  const el = scrollerOf(event);
  if (el) moving.delete(el);
};
const PASSIVE = { capture: true, passive: true };

/** The time between starting to listen and having heard from everything that was moving already. */
interface Settling {
  over: Promise<void>;
  end(): void;
}

let listening = false;
let settling: Settling | null = null;

/**
 * Listen for scrolling, because there is no asking a scroller whether it is moving, only
 * having heard it. Does nothing if xray is listening already.
 */
export function listenForScrolling(): void {
  if (listening) return;
  listening = true;
  window.addEventListener('scroll', onScroll, PASSIVE);
  window.addEventListener('scrollend', onScrollEnd, PASSIVE);
  settling = settle();
}

export function stopListeningForScrolling(): void {
  if (!listening) return;
  listening = false;
  window.removeEventListener('scroll', onScroll, PASSIVE);
  window.removeEventListener('scrollend', onScrollEnd, PASSIVE);
  settling?.end();
  moving = new WeakMap();
}

/**
 * Whatever is moving says so once a frame, before that frame's animation callbacks. So it
 * takes one frame, as long as it began after xray was listening: its time says so, or a task
 * of xray's that ran first, as a frame is all one task. A frame and not a time, because a
 * script that holds the page up for a second has not heard anything in it.
 */
function settle(): Settling {
  const since = performance.now();
  let isLater = false;
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    isLater = true;
    port1.close();
  };
  port2.postMessage(null);
  let frame = 0;
  let timer = 0;
  let resolve!: () => void;
  const over = new Promise<void>((done) => (resolve = done));
  const mine: Settling = {
    over,
    end() {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      if (settling === mine) settling = null;
      resolve();
    },
  };
  const onFrame = (began: number): void => {
    if (isLater || began >= since) mine.end();
    else frame = requestAnimationFrame(onFrame);
  };
  frame = requestAnimationFrame(onFrame);
  // A page out of view may have no frames, and then nobody is watching it scroll. Twice, as the
  // first could be due only because a script held up the frames as well.
  const wait = (then: () => void) => (timer = setTimeout(then, AT_REST_AFTER) as unknown as number);
  wait(() => (document.hidden ? mine.end() : wait(mine.end)));
  return mine;
}

/** Null once it is known what is moving, and where nothing is scrolled so it does not matter. */
export function untilSettled(elements: Element[]): Promise<void> | null {
  return settling && elements.some(isScrolled) ? settling.over : null;
}

function isMoving(el: Element): boolean {
  const heard = moving.get(el);
  if (heard === undefined) return false;
  if (native(el, 'isConnected') && ('onscrollend' in window || performance.now() - heard < AT_REST_AFTER)) return true;
  moving.delete(el);
  return false;
}

const isScrolled = (el: Element): boolean => native(el, 'scrollTop') !== 0 || native(el, 'scrollLeft') !== 0;
const snaps = (el: Element): boolean => (getComputedStyle(el).scrollSnapType || 'none') !== 'none';

/** Set once a scroller could not be put back exactly, which there is no reason to try again. */
let failed: Hold | null = null;

/**
 * Get ready to put the page into another variant and have it laid out there.
 *
 * Reading the positions also finishes any layout the browser was putting off, which it would
 * otherwise do in the other variant.
 */
export function keepScroll(elements: Element[]): PutBack | Hold {
  const places = elements.filter(isScrolled).map((el) => ({ el, top: native(el, 'scrollTop'), left: native(el, 'scrollLeft') }));
  if (!places.length) return () => true;
  if (failed) return failed;

  for (const { el } of places) {
    // Putting it back would stop it there.
    if (isMoving(el)) return { why: 'this page was being scrolled at the time. Scan again once it is still', passes: true, stands: () => isMoving(el) };
    if (settling) return { why: 'xray had only just started listening for scrolling, and cannot tell yet whether this page is still. Scan again', passes: true, stands: () => settling !== null };
    // It could settle on something else than it had.
    if (snaps(el)) {
      return {
        why: 'something here that is scrolled snaps into place, and might not go back to where it was. Scroll it to the start and scan again',
        passes: false,
        stands: () => native(el, 'isConnected') && isScrolled(el) && snaps(el),
      };
    }
  }

  return () => {
    const isBack = ({ el, top, left }: (typeof places)[number]) => native(el, 'scrollTop') === top && native(el, 'scrollLeft') === left;
    for (const place of places) {
      const scrollTo: (to: ScrollToOptions) => void = native(place.el, 'scrollTo');
      // Instant, or a page that asks for smooth scrolling would be seen to travel.
      if (!isBack(place)) scrollTo.call(place.el, { top: place.top, left: place.left, behavior: 'instant' });
    }
    if (places.every(isBack)) return true;
    failed = {
      why: 'checking them moved something you had scrolled, and xray could not put it back. Reload the page and scan again',
      passes: false,
      stands: () => true,
    };
    return false;
  };
}
