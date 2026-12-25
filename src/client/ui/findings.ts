/**
 * The page's findings, tied back to elements.
 *
 * A `Recording` is made to be written to disk, so it says which line a problem is on but
 * not which element showed it, and names no selector for a page without source stamps.
 * The list needs both. This reads the elements a sweep analysed a second time, while the
 * resolver still remembers everything about them, and groups what it finds by where
 * someone would go to fix it.
 */

import { analyseElement, ProbeNeeded, type ElementReport, type Finding } from '../analyse.js';
import type { RecordDeps } from '../record.js';
import { parentOf } from '../tokens.js';
import { basename } from './panel.js';
import { byVerdict, isProblem, tally, type Tally } from './verdicts.js';

/** One kind of element at a place, and what choosing it will show. */
export interface PageEntry {
  /** The same in the next scan if the page has not changed, so focus can stay put. */
  id: string;
  tag: string;
  /** False when the place is where a component was used, and this is something inside it. */
  exact: boolean;
  /** Worst first, and only what belongs to this place. */
  findings: Finding[];
  /** The elements it was seen on. Weak, so a list left open keeps nothing the page threw away. */
  elements: WeakRef<Element>[];
}

/** Somewhere to go and make a change: a line of source, or a rule. */
export interface PageGroup {
  id: string;
  /** Leading folders of the path, or empty. */
  folder: string;
  name: string;
  /** The stylesheet, for a rule. */
  sheet: string;
  counts: Tally[];
  /** Elements on the page that come from here and look like the ones with findings. */
  elements: number;
  entries: PageEntry[];
}

export interface PageFindings {
  groups: PageGroup[];
  /** For the whole page. */
  counts: Tally[];
}

interface Place {
  key: string;
  file: string | null;
  line: number | null;
  exact: boolean;
}

/** Off the prototypes: a form exposes its controls as properties of itself. */
const hasAttribute = Element.prototype.hasAttribute;
const getAttribute = Element.prototype.getAttribute;

const shapeOf = (el: Element) => [el.localName, ...[...el.classList].sort()].join('.');

/** Where a sweep reports this element. Has to agree with `attribute` in `record.ts`. */
function placeOf(el: Element): Place {
  let exact = true;
  for (let node: Element | null = el; node; node = parentOf(node)) {
    const src = getAttribute.call(node, 'data-xray-src');
    if (src) {
      const [, file, line] = /^(.*):(\d+):\d+$/.exec(src) ?? [];
      return { key: src, file: file || src, line: line ? Number(line) : null, exact };
    }
    exact = false;
  }
  return { key: `shape:${shapeOf(el)}`, file: null, line: null, exact: true };
}

/** A new task, so that input and rendering can go first. */
const nextTask = () =>
  new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });

const SLICE_MS = 8;
/** As in the sweep: put off this many probe passes per element, then stop being polite. */
const MAX_DEFERRED = 8;

function pacer(signal: AbortSignal) {
  let until = performance.now() + SLICE_MS;
  return async (now = false) => {
    if (!now && performance.now() < until) return;
    await nextTask();
    if (signal.aborted) throw new DOMException('The sweep was aborted.', 'AbortError');
    until = performance.now() + SLICE_MS;
  };
}

/**
 * Group the findings of `analysed`, the elements a sweep looked at.
 *
 * Counts exactly as `recordPage` does, so on a page that has not moved in between the
 * totals are the recording's. The caller compares the two rather than assume it.
 */
export async function groupFindings(
  deps: RecordDeps,
  analysed: Iterable<Element>,
  signal: AbortSignal,
  onProgress: (done: number, total: number) => void,
): Promise<PageFindings> {
  const pause = pacer(signal);
  const elements = [...analysed];

  interface Draft {
    place: { folder: string; name: string; sheet: string };
    /** One per finding a recording would list. */
    unique: Finding[];
    shapes: Set<string>;
    entries: Map<string, PageEntry>;
    file: string | null;
    line: number | null;
  }
  const drafts = new Map<string, Draft>();
  /** Finding, to the group it was first counted in. */
  const counted = new Map<string, Draft>();

  for (const [i, el] of elements.entries()) {
    await pause();
    onProgress(i, elements.length);
    if (!el.isConnected) continue;
    const report = await reportOn(el, deps, pause);
    if (!report) continue;
    const place = placeOf(el);
    const mine = new Map<Draft, Finding[]>();

    for (const finding of report.findings) {
      if (finding.severity === 'ok') continue;
      const key = [place.key, finding.prop, finding.kind, finding.tokens[0] ?? '', finding.computed].join('|');
      let draft = counted.get(key);
      if (!draft) {
        const where = place.file ? describeSource(place.file, place.line) : describeRule(finding);
        const id = `${where.folder}${where.name}|${where.sheet}`;
        draft = drafts.get(id);
        if (!draft) {
          draft = { place: where, unique: [], shapes: new Set(), entries: new Map(), file: place.file, line: place.line };
          drafts.set(id, draft);
        }
        counted.set(key, draft);
        draft.unique.push(finding);
      }
      const list = mine.get(draft);
      if (list) list.push(finding);
      else mine.set(draft, [finding]);
    }

    for (const [draft, findings] of mine) {
      draft.shapes.add(`${place.key}|${shapeOf(el)}`);
      // Two rows of one list can differ, when one of them sits in another theme. Choosing
      // an entry has to show what the entry said, so those are two entries.
      const signature = findings.map((f) => `${f.prop} ${f.kind} ${f.computed}`).join('|');
      const id = `${draft.place.folder}${draft.place.name}|${draft.place.sheet}|${report.tag}|${signature}`;
      const entry = draft.entries.get(id);
      if (entry) entry.elements.push(new WeakRef(el));
      else {
        findings.sort(byVerdict);
        draft.entries.set(id, { id, tag: report.tag, exact: place.exact, findings, elements: [new WeakRef(el)] });
      }
    }
  }

  const alike = drafts.size ? await countAlike(new Set([...drafts.values()].flatMap((d) => [...d.shapes])), pause) : new Map();
  onProgress(1, 1);

  // Problems by severity, then the untokenised, which only decide between places without any.
  const weigh = ({ unique }: Draft) => [
    ...(['high', 'medium', 'low'] as const).map((s) => unique.filter((f) => isProblem(f) && f.severity === s).length),
    unique.filter((f) => !isProblem(f)).length,
  ];
  const groups = [...drafts]
    .map(([id, draft]) => ({ id, draft, weight: weigh(draft) }))
    .sort(
      (a, b) =>
        b.weight[0]! - a.weight[0]! ||
        b.weight[1]! - a.weight[1]! ||
        b.weight[2]! - a.weight[2]! ||
        b.weight[3]! - a.weight[3]! ||
        (a.draft.file ?? '').localeCompare(b.draft.file ?? '') ||
        (a.draft.line ?? 0) - (b.draft.line ?? 0) ||
        a.id.localeCompare(b.id),
    )
    .map(({ id, draft }): PageGroup => ({
      id,
      ...draft.place,
      counts: tally(draft.unique),
      elements: [...draft.shapes].reduce((sum, shape) => sum + (alike.get(shape) ?? 0), 0),
      entries: [...draft.entries.values()].sort(
        (a, b) => byVerdict(a.findings[0]!, b.findings[0]!),
      ),
    }));
  return { groups, counts: tally([...drafts.values()].flatMap((d) => d.unique)) };
}

async function reportOn(
  el: Element,
  deps: RecordDeps,
  pause: (now?: boolean) => Promise<void>,
): Promise<ElementReport | null> {
  for (let probes = 0; ; ) {
    try {
      return analyseElement(el, deps.collectedFor(el), deps.resolver, {
        ...deps.analyseOptions,
        signature: false,
        deferProbes: probes < MAX_DEFERRED,
      });
    } catch (error) {
      // Anything else was reported by the sweep already, as a warning.
      if (!(error instanceof ProbeNeeded)) return null;
      probes++;
      await pause(true);
      try {
        error.run();
      } catch {
        probes = MAX_DEFERRED;
      }
      await pause(true);
    }
  }
}

/**
 * How many elements on the page share each place and shape.
 *
 * A sweep looks at three of each and stops, so its own count would call a list of fifty
 * rows "3 elements".
 */
async function countAlike(wanted: Set<string>, pause: () => Promise<void>): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const roots: Node[] = [document.body];
  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, (node) =>
      hasAttribute.call(node as Element, 'data-xray') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    );
    let node: Node | null = root instanceof Element ? root : walker.nextNode();
    for (let i = 1; node; i++) {
      const el = node as Element;
      if (el.shadowRoot instanceof ShadowRoot) roots.push(el.shadowRoot);
      const key = `${placeOf(el).key}|${shapeOf(el)}`;
      if (wanted.has(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
      if (i % 50 === 0) await pause();
      node = walker.nextNode();
    }
  }
  return counts;
}

function describeSource(file: string, line: number | null) {
  const cut = file.lastIndexOf('/') + 1;
  return { folder: file.slice(0, cut), name: file.slice(cut) + (line === null ? '' : `:${line}`), sheet: '' };
}

function describeRule({ specified }: Finding) {
  if (!specified?.selector) return { folder: '', name: 'Inline styles', sheet: '' };
  return { folder: '', name: specified.selector, sheet: specified.sheetHref ? basename(specified.sheetHref) : '' };
}
