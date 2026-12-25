/**
 * Values that are deliberate, and so are not counted.
 *
 * A QR code has to stay white, and nothing in a stylesheet tells it from a card somebody forgot
 * to tokenise. So the page says: with an attribute where the element is written, or with a
 * selector in the options. Either covers the element and everything inside it, through shadow
 * roots, because going up from an element steps from a shadow root onto its host.
 */

import type { ElementIgnore } from '../shared/api.js';
import { bare, parentOf } from './tokens.js';

export const IGNORE_ATTRIBUTE = 'data-xray-ignore';

/** What was written about one element. */
export type Cause = Pick<ElementIgnore, 'by' | 'selector' | 'reason'>;

/** As the panel names an element, so that the two can be told to be the same one. */
export function nameOf(el: Element): string {
  const { localName, classList } = bare(el);
  const id = bare(el).getAttribute('id');
  return `${localName}${id ? `#${id}` : ''}${[...classList].slice(0, 3).map((c) => `.${c}`).join('')}`;
}

export class Ignores {
  private readonly selectors: string[] = [];

  constructor(selectors: readonly string[] = []) {
    const nowhere = document.createDocumentFragment();
    for (const selector of new Set(selectors)) {
      try {
        if (typeof selector !== 'string') throw new TypeError('not a string');
        nowhere.querySelector(selector);
        this.selectors.push(selector);
      } catch {
        console.warn(`[xray] ${JSON.stringify(selector)} in the \`ignore\` option is not a CSS selector, so it is skipped.`);
      }
    }
  }

  /** What is written about `el` itself. Read afresh each time, since the page can change it. */
  on(el: Element): Cause | null {
    const node = bare(el);
    // It ends up in a terminal too, where a control character could do anything.
    const text = node.getAttribute(IGNORE_ATTRIBUTE)?.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();
    // React writes `data-xray-ignore` as "true", and `data-xray-ignore={false}` as "false".
    // Anything else, "no" and "0" among them, is a reason.
    if (text !== undefined && !/^false$/i.test(text)) {
      const reason = /^true$/i.test(text) ? '' : text;
      return { by: IGNORE_ATTRIBUTE, selector: null, reason: reason || null };
    }
    // Selectors are written about the document. The same class in a shadow tree is another matter.
    if (!this.selectors.length || node.getRootNode() !== node.ownerDocument) return null;
    const selector = this.selectors.find((s) => node.matches(s));
    return selector === undefined ? null : { by: 'ignore option', selector, reason: null };
  }

  /** What leaves `el` out: the outermost of what is written about it and about everything it is in. */
  covering(el: Element): { el: Element; cause: Cause } | null {
    let found: { el: Element; cause: Cause } | null = null;
    for (let node: Element | null = el; node; node = parentOf(node)) {
      const cause = this.on(node);
      if (cause) found = { el: node, cause };
    }
    return found;
  }

  /** `covering`, as `inspect()` reports it. */
  describe(el: Element): ElementIgnore | null {
    const found = this.covering(el);
    return found && { ...found.cause, on: nameOf(found.el) };
  }
}
