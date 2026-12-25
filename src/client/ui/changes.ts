/** What a batch of page mutations could mean for findings already worked out. */

import { IGNORE_ATTRIBUTE } from '../ignore.js';
import { bare, type Axis } from '../tokens.js';

export interface Change {
  /** A stylesheet came or went, so the rules themselves have to be read again. */
  sheets: boolean;
  /** An axis moved: the page switched its own theme, mode or density. */
  theme: boolean;
  /** Elements, classes or inline styles changed. Findings may differ, and may well not. */
  content: boolean;
  /** Anything at all that could have moved something on screen. */
  moved: boolean;
}

/** Inline properties that animations write every frame, and that no finding is made from. */
const MOTION = /^(?:transform|translate|rotate|scale|opacity|filter|will-change|transition|animation)[-\s:]/;

const settledStyle = (style: string | null) =>
  (style ?? '')
    .split(';')
    .map((declaration) => declaration.trim())
    .filter((declaration) => declaration && !MOTION.test(declaration))
    .join(';');

const classesOf = (value: string | null) => new Set((value ?? '').split(/\s+/).filter(Boolean));

/** The classes in one and not the other. Order means nothing. */
function classesMoved(before: string | null, after: string | null): string[] {
  const [a, b] = [classesOf(before), classesOf(after)];
  return [...[...a].filter((c) => !b.has(c)), ...[...b].filter((c) => !a.has(c))];
}

export function classify(records: MutationRecord[], axes: Axis[]): Change {
  const change: Change = { sheets: false, theme: false, content: false, moved: false };
  /** What each attribute was when the batch began. */
  const before = new Map<Element, Map<string, string | null>>();

  const look = (nodes: NodeList) => {
    for (const node of nodes) {
      const name = node instanceof Element ? bare(node).nodeName : '';
      if (name === 'STYLE' || name === 'LINK') change.sheets = true;
      else if (!(node instanceof Element)) change.moved = true;
      // Our own probes come and go on every analysis and move nothing.
      else if (!bare(node).hasAttribute('data-xray')) {
        change.moved = true;
        if (name !== 'SCRIPT') change.content = true;
      }
    }
  };

  for (const record of records) {
    if (record.type === 'childList') {
      look(record.addedNodes);
      look(record.removedNodes);
      continue;
    }
    const el = record.target as Element;
    const name = record.attributeName!;
    let known = before.get(el);
    if (!known) before.set(el, (known = new Map()));
    if (!known.has(name)) known.set(name, record.oldValue);
  }

  // Only the net change counts. Probing an axis swaps classes on the page and puts them
  // back before anyone can see, and every one of those swaps is in here.
  const themeClasses = new Set(axes.flatMap((a) => a.variants.filter((v) => v.kind === 'class').map((v) => v.name)));
  for (const [el, attributes] of before) {
    if (!bare(el).isConnected) continue;
    for (const [name, was] of attributes) {
      const now = bare(el).getAttribute(name);
      if (was === now) continue;
      if (name === 'class') {
        const moved = classesMoved(was, now);
        if (!moved.length) continue;
        if (moved.some((c) => themeClasses.has(c))) change.theme = true;
        else change.content = true;
      } else if (name === 'style') {
        if (settledStyle(was) !== settledStyle(now)) change.content = true;
      } else if (name === IGNORE_ATTRIBUTE) {
        change.content = true;
      } else {
        change.theme = true;
      }
      change.moved = true;
    }
  }
  return change;
}
