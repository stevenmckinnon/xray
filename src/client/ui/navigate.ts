/** Moving around the tree from a pinned element, the way the eye reads it. */

import { bare, isTooling, parentOf } from '../tokens.js';

export type Step = 'parent' | 'child' | 'previous' | 'next';

/** Elements with nothing to look at. Landing on one would read as a dead key. */
const INVISIBLE = new Set(['script', 'style', 'link', 'meta', 'title', 'base', 'head', 'template', 'noscript']);

function visitable(el: Element): boolean {
  if (isTooling(el)) return false;
  if (INVISIBLE.has(bare(el).localName)) return false;
  return getComputedStyle(el).display !== 'none';
}

/**
 * Shadow content first, then light children: the inverse of `parentOf`, which
 * sends both back to the host. Anything reachable going up is reachable going down.
 */
function childrenOf(el: Element): Element[] {
  const { shadowRoot, children } = bare(el);
  return [...(shadowRoot?.children ?? []), ...children];
}

export function stepFrom(el: Element, step: Step): Element | null {
  const parent = parentOf(el);
  if (step === 'parent') return parent;
  if (step === 'child') return childrenOf(el).find(visitable) ?? null;
  if (!parent) return null;
  const siblings = childrenOf(parent);
  const at = siblings.indexOf(el);
  if (at === -1) return null;
  // Outwards from here rather than filtering the lot: the answer is nearly always
  // the next one along, and a list can have thousands.
  const onwards = step === 'next' ? siblings.slice(at + 1) : siblings.slice(0, at).reverse();
  return onwards.find(visitable) ?? null;
}
