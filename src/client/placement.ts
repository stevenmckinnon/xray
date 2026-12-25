/**
 * Where to put the panel. Pure geometry, so it can be tested without a browser.
 *
 * Two rules, in this order: stay next to the element, and stay on screen. The
 * first is what makes the panel feel attached to what you are inspecting; the
 * second is not negotiable, because a panel half off the bottom of the window is
 * worse than one in the wrong place.
 */

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Size {
  width: number;
  height: number;
}

export type Side = 'right' | 'left' | 'below' | 'above';

export interface Placement {
  left: number;
  top: number;
  /** Which side was chosen, and whether it actually had room. */
  side: Side;
  fitted: boolean;
}

const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), Math.max(min, max));

/**
 * Flip, then shift.
 *
 * Sides are tried in order and the first with room wins. Horizontal first: the
 * panel is tall and narrow, so beside an element is usually both closer and less
 * obstructive than under it.
 *
 * When no side has room — an element filling the viewport — the least cramped
 * side is used and the result is clamped. Overlapping is accepted only when
 * there is nowhere that does not.
 */
export function placePanel(target: Box, panel: Size, viewport: Size, margin = 12): Placement {
  const sides: { side: Side; room: number; need: number; left: number; top: number }[] = [
    {
      side: 'right',
      room: viewport.width - target.right - margin * 2,
      need: panel.width,
      left: target.right + margin,
      top: target.top,
    },
    {
      side: 'left',
      room: target.left - margin * 2,
      need: panel.width,
      left: target.left - margin - panel.width,
      top: target.top,
    },
    {
      side: 'below',
      room: viewport.height - target.bottom - margin * 2,
      need: panel.height,
      left: target.left,
      top: target.bottom + margin,
    },
    {
      side: 'above',
      room: target.top - margin * 2,
      need: panel.height,
      left: target.left,
      top: target.top - margin - panel.height,
    },
  ];

  const fits = sides.find((s) => s.room >= s.need);
  // `need` is a panel dimension and so never zero in practice, but a ratio is
  // only a fair comparison between sides while that holds.
  const chosen = fits ?? sides.reduce((best, s) => (s.room / s.need > best.room / best.need ? s : best));

  return {
    left: clamp(chosen.left, margin, viewport.width - panel.width - margin),
    top: clamp(chosen.top, margin, viewport.height - panel.height - margin),
    side: chosen.side,
    fitted: fits !== undefined,
  };
}

/** Below this a panel is a letterbox, and covering part of the element is the lesser evil. */
const MIN_HEIGHT = 240;

/**
 * `placePanel`, but willing to be shorter before it is willing to be in the way.
 *
 * The panel scrolls internally, so on a wide element halfway down the page a
 * shorter panel above or below beats a full-height one on top of it.
 */
export function fitPanel(
  target: Box,
  panel: Size,
  viewport: Size,
  margin = 12,
): Placement & { height: number } {
  const natural = placePanel(target, panel, viewport, margin);
  if (natural.fitted) return { ...natural, height: panel.height };
  const room = Math.max(viewport.height - target.bottom, target.top) - margin * 2;
  if (room < MIN_HEIGHT || room >= panel.height) return { ...natural, height: panel.height };
  return { ...placePanel(target, { width: panel.width, height: room }, viewport, margin), height: room };
}

/** Enough of a sheet to read one whole finding under the header. */
const COMFORTABLE_SHEET = 300;
/** Less than this and nothing useful shows, so covering the element is better. */
const MIN_SHEET = 200;

/**
 * Where the narrow-screen sheet goes, given the height above the toolbar.
 *
 * At the bottom, unless that covers the element that was tapped. Then: a shorter
 * sheet if there is useful room under the element, the top of the screen if there
 * is room over it, and only when neither works, over it anyway.
 */
export function placeSheet(
  target: { top: number; bottom: number },
  height: number,
  available: number,
  gap = 8,
): { top: number; height: number } {
  const atBottom = (h: number) => ({ top: Math.max(gap, available - gap - h), height: h });
  const offscreen = target.bottom <= 0 || target.top >= available;
  const below = available - gap * 2 - target.bottom;
  if (offscreen || below >= height) return atBottom(height);
  const above = target.top - gap * 2;
  if (below >= Math.min(height, COMFORTABLE_SHEET)) return atBottom(below);
  if (above > below && above >= Math.min(height, MIN_SHEET)) return { top: gap, height: Math.min(height, above) };
  if (below >= MIN_SHEET) return atBottom(below);
  return atBottom(height);
}

export interface Slot {
  left: number;
  top: number;
  height: number;
  side: 'left' | 'right';
}

const intersects = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/**
 * Where the docked list may go: the full height of one side of the window.
 *
 * It stays on the side it is on unless that covers the pinned element and the other side
 * would not, so that it does not hop about while someone works down it. An element as wide
 * as the window rules out both, and then the list keeps its side and gives up height.
 */
export function placeList(
  target: Box | null,
  width: number,
  viewport: Size,
  side: 'left' | 'right' = 'right',
  margin = 12,
): Slot {
  const dock = (at: 'left' | 'right', top = margin, bottom = viewport.height - margin): Slot => ({
    left: at === 'left' ? margin : Math.max(margin, viewport.width - margin - width),
    top,
    height: Math.max(0, bottom - top),
    side: at,
  });
  const covers = ({ left, top, height }: Slot) =>
    target !== null &&
    intersects({ left, top, right: left + width, bottom: top + height }, target);

  const here = dock(side);
  if (!target || !covers(here)) return here;
  const there = dock(side === 'left' ? 'right' : 'left');
  if (!covers(there)) return there;

  const above = dock(side, margin, target.top - margin);
  const below = dock(side, target.bottom + margin);
  const roomier = below.height >= above.height ? below : above;
  return roomier.height >= MIN_HEIGHT ? roomier : here;
}
