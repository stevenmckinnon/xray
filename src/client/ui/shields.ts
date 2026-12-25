/**
 * Covers for the page's frames.
 *
 * A press inside a frame goes to the frame's own document, and the keyboard follows it there.
 * xray would neither see the press nor hear another key. So while it is active each frame has
 * a transparent cover in xray's layer, and a press on that is a press on the `<iframe>`.
 */

import { bare } from '../tokens.js';

type StyleRoot = Document | ShadowRoot;

export class Shields {
  private covers = new Map<HTMLIFrameElement, HTMLElement>();
  private rects = new Map<HTMLIFrameElement, string>();
  private roots: StyleRoot[] = [document];
  private frame = 0;

  /**
   * `layer` is what holds everything else xray draws. `skip` says which frames are a tool's
   * own, and are to be left working.
   */
  constructor(
    private layer: Element,
    private skip: (el: Element) => boolean,
  ) {}

  /** Look for frames again, in these roots as well as any known before that are still there. */
  sync(roots: StyleRoot[] = []): void {
    this.roots = [...new Set([...this.roots, ...roots])].filter((root) => root === document || root.isConnected);
    const found = new Set(this.roots.flatMap((root) => [...root.querySelectorAll('iframe')]).filter((el) => !this.skip(el)));
    for (const [el, cover] of this.covers) {
      if (found.has(el)) continue;
      cover.remove();
      this.covers.delete(el);
      this.rects.delete(el);
    }
    for (const el of found) {
      if (this.covers.has(el)) continue;
      const cover = document.createElement('div');
      cover.className = 'shield';
      this.covers.set(el, cover);
    }
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (this.covers.size) this.follow();
  }

  /**
   * Keep every cover where its frame is.
   *
   * Once a frame, for as long as the page has any. Scrolling and resizing announce themselves,
   * but an animation or an image arriving moves things without a word, and a cover left
   * behind would let the next press through.
   */
  private follow = (): void => {
    const next = [...this.covers].map(([el, cover]) => ({ el, cover, rect: el.getBoundingClientRect() }));
    for (const { el, cover, rect } of next) {
      const at = `${rect.left},${rect.top},${rect.width},${rect.height}`;
      if (this.rects.get(el) === at) continue;
      this.rects.set(el, at);
      if (!rect.width || !rect.height) {
        cover.remove();
        continue;
      }
      cover.style.cssText = `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px`;
      if (!cover.isConnected) this.layer.prepend(cover);
    }
    this.frame = requestAnimationFrame(this.follow);
  };

  /**
   * What the page has under an event that landed on a cover, or null when it did not land on
   * one. Not always the frame: a cover is in front of everything, and a dialog or a sticky
   * header can be over the frame it is for.
   */
  under(event: Event, target: EventTarget): Element | null {
    const frame = [...this.covers].find(([, cover]) => cover === target)?.[0];
    if (!frame) return null;
    // A touch event has no point of its own, and is only ever stopped.
    return event instanceof MouseEvent ? (pageElementAt(event.clientX, event.clientY) ?? frame) : frame;
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    for (const cover of this.covers.values()) cover.remove();
    this.covers.clear();
    this.rects.clear();
  }
}

/** The topmost element that is not xray's, looking inside open shadow roots. */
function pageElementAt(x: number, y: number): Element | null {
  let found: Element | null = null;
  for (let root: Document | ShadowRoot | null = document; root; root = found && bare(found).shadowRoot) {
    const scope: Document | ShadowRoot = root;
    // A shadow root answers with what is outside it as well.
    const next: Element | undefined = scope.elementsFromPoint(x, y).find((el) => bare(el).getRootNode() === scope && !bare(el).hasAttribute('data-xray'));
    if (!next) break;
    found = next;
  }
  return found;
}
