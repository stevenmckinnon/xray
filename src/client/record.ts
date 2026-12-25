/**
 * Sweep a whole page instead of one element.
 *
 * The overlay is for the element under your cursor. This is the same analysis
 * pointed at everything, aggregated by the source location that produced it, so
 * the output is a work list per file rather than a pile of DOM nodes.
 *
 * Two things make that affordable. Token resolution is already cached per theme
 * context, so the thousandth element in the same theme costs a `getComputedStyle`
 * rather than a full probe pass. And elements are sampled per source location:
 * the fiftieth row of a list is the same JSX line as the first and cannot tell
 * you anything new, so a handful of each is enough.
 */

import type { Recording, RecordedFinding, RecordedIgnore } from '../shared/recording.js';
import { RECORDING_VERSION } from '../shared/recording.js';
import { atLeast, severityRank, type Severity } from '../shared/types.js';
import { analyseElement, ProbeNeeded, RenderNeeded, type ElementReport, type Finding } from './analyse.js';
import type { Collected } from './cssom.js';
import { nameOf, type Cause, type Ignores } from './ignore.js';
import { activeVariant, bare, isTooling, parentOf, type RenderWant, type TokenResolver } from './tokens.js';

export interface RecordOptions {
  /** Where to start. Default `document.body`. */
  root?: Element;
  /** Elements to analyse per source location. Default 3. */
  perSource?: number;
  /** Hard cap, so a pathological page cannot hang the tab. Default 2000. */
  maxElements?: number;
  /** Lowest severity to keep. Default `low`, which is everything but `ok`. */
  minSeverity?: Severity;
}

/** Nodes that never render a box worth analysing. */
const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'LINK',
  'META',
  'TITLE',
  'HEAD',
  'BASE',
  'TEMPLATE',
  'NOSCRIPT',
  'BR',
  'WBR',
  'PARAM',
  'SOURCE',
  'TRACK',
]);

/**
 * How far a sweep has got. It hands one of these over between every two units of work,
 * and nothing it has done to the page is outstanding at that point.
 */
interface Step {
  done: number;
  /** Elements to analyse, or null while still finding out. */
  total: number | null;
  /** End the slice here, however much of it is left: usually because the next unit is a long one. */
  heavy?: boolean;
}

const GATHERING: Step = { done: 0, total: null };
const WALK_CHUNK = 100;

/**
 * Probe passes to put off per element before doing them on the spot. An element needs one
 * for its context and one per axis, so this is only reached on a page that changes context
 * faster than it can be read, where starting over would never end.
 */
const MAX_DEFERRED = 8;
/** The same for rendering elements together, which on a page that holds still takes one go. */
const MAX_RENDERS = 3;

/**
 * Every element under `root`, descending into shadow roots.
 *
 * Anything xray injected is skipped along with its subtree — probe hosts are
 * transient, but the overlay is not, and inspecting our own panel produces
 * findings about our own hardcoded styling. So are the hosts dev servers add.
 *
 * What the page says to ignore goes to `skipped`, outermost element only, and nothing inside
 * it is looked at.
 */
function* walk(root: Element, out: Element[], cap: number, ignores?: Ignores, skipped: Skipped[] = []): Generator<Step, boolean> {
  const above = ignores?.covering(root);
  if (above) {
    skipped.push(above);
    return false;
  }
  const queue: Element[] = [root];
  // Indexed rather than `shift`ed, which moves the whole queue along every time.
  for (let i = 0; i < queue.length; i++) {
    const el = queue[i]!;
    if (isTooling(el)) continue;
    const node = bare(el);
    const rendered = !SKIP_TAGS.has(node.tagName);
    const cause = ignores?.on(el);
    if (cause) {
      if (rendered) skipped.push({ el, cause });
      continue;
    }
    if (rendered) {
      if (out.length >= cap) return true;
      out.push(el);
    }
    for (const child of node.children) queue.push(child);
    const shadow = node.shadowRoot;
    if (shadow) for (const child of shadow.children) queue.push(child);
    if (i % WALK_CHUNK === WALK_CHUNK - 1) yield GATHERING;
  }
  return false;
}

/** An element the page says to ignore, and where it says so. */
interface Skipped {
  el: Element;
  cause: Cause;
}

/** What a recording says of the elements it left out. Reads attributes and measures nothing. */
function* summarise(skipped: Skipped[]): Generator<Step, NonNullable<Recording['ignored']>> {
  const by = new Map<string, RecordedIgnore>();
  const files = new Set<string | null>();
  for (const { el, cause } of skipped) {
    const { file, line, key } = attribute(el);
    const id = [cause.by, cause.selector, cause.reason, key].join('|');
    const hit = by.get(id);
    if (hit) hit.elements++;
    else by.set(id, { ...cause, file, line, example: nameOf(el), elements: 1 });

    // Each with the file of whatever it is inside, for one that has none of its own.
    const inside: [Element, string | null][] = [[el, file]];
    for (let i = 0; i < inside.length; i++) {
      const [child, around] = inside[i]!;
      const node = bare(child);
      const from = placeIn(node.getAttribute('data-xray-src'))?.file ?? around;
      files.add(from);
      for (const next of [...node.children, ...(node.shadowRoot?.children ?? [])]) inside.push([next, from]);
      if (i % WALK_CHUNK === WALK_CHUNK - 1) yield GATHERING;
    }
  }
  return {
    elements: skipped.length,
    by: [...by.values()],
    files: [...files].sort((a, b) => (a ?? '').localeCompare(b ?? '')),
  };
}

/** What the page says to ignore, now, without a sweep. */
export function ignoredIn(root: Element, ignores: Ignores): Pick<NonNullable<Recording['ignored']>, 'elements' | 'by'> {
  const skipped: Skipped[] = [];
  for (const _ of walk(root, [], Infinity, ignores, skipped)) continue;
  const steps = summarise(skipped);
  for (;;) {
    const { done, value } = steps.next();
    if (done) return { elements: value.elements, by: value.by };
  }
}

interface Attribution {
  file: string | null;
  line: number | null;
  column: number | null;
  exact: boolean;
  /** The grouping key: source location, or a shape fingerprint when there is none. */
  key: string;
}

/** Where a `data-xray-src` points. */
function placeIn(src: string | null): Pick<Attribution, 'file' | 'line' | 'column'> | null {
  if (!src) return null;
  // `file:line:col`, but a Windows path can carry a drive colon, so split
  // from the right.
  const parts = src.split(':');
  const column = Number(parts.pop());
  const line = Number(parts.pop());
  const file = parts.join(':');
  return {
    file: file || src,
    line: Number.isFinite(line) ? line : null,
    column: Number.isFinite(column) ? column : null,
  };
}

/**
 * Where a finding on this element should be reported.
 *
 * `data-xray-src` only lands on elements written in your own JSX, so a design
 * system's internal nodes have none. Walking up to the nearest stamped ancestor
 * points at the line you can actually change — where you used the component —
 * and `exact` records that the finding is really about something inside it.
 *
 * Elements with no stamped ancestor at all still get grouped, by tag and class,
 * so a page with no source attribution degrades to a useful report rather than
 * to one bucket of everything.
 */
function attribute(el: Element): Attribution {
  let exact = true;
  // `parentOf` rather than `parentElement`: a node inside a shadow root has no
  // parent element, and its stamped ancestor is on the other side of the host.
  for (let node: Element | null = el; node; node = parentOf(node)) {
    const src = bare(node).getAttribute('data-xray-src');
    const place = placeIn(src);
    if (place) return { ...place, exact, key: src! };
    exact = false;
  }
  const { tagName, classList } = bare(el);
  const shape = `${tagName.toLowerCase()}${classList.length ? `.${[...classList].sort().join('.')}` : ''}`;
  return { file: null, line: null, column: null, exact: true, key: `shape:${shape}` };
}

function describe(el: Element): string {
  const { tagName, classList } = bare(el);
  const classes = [...classList].slice(0, 2);
  return `${tagName.toLowerCase()}${classes.map((c) => `.${c}`).join('')}`;
}

/** Collapse a live finding into the flat, serialisable shape a baseline stores. */
function flatten(finding: Finding, where: Attribution, example: string): RecordedFinding {
  return {
    file: where.file,
    line: where.line,
    column: where.column,
    exact: where.exact,
    prop: finding.prop,
    kind: finding.kind,
    severity: finding.severity,
    computed: finding.computed,
    authored: finding.specified?.value ?? null,
    // Only an exact match counts as "the token this is". A near miss travels in
    // `nearest`, where it cannot be read as an identity.
    token: finding.tokens[0] ?? null,
    nearest: finding.nearest
      ? { name: finding.nearest.name, delta: finding.nearest.delta, unit: finding.nearest.unit }
      : null,
    axis: finding.variants?.axis ?? null,
    wrongIn: finding.variants?.wrongIn ?? [],
    message: finding.message,
    elements: 1,
    example,
  };
}

export interface RecordDeps {
  resolver: TokenResolver;
  collectedFor: (el: Element) => Collected;
  analyseOptions: { lengthTolerance: number; colorTolerance: number };
  /** What to leave out. Nothing, without it. */
  ignores?: Ignores;
}

export function recordPage(deps: RecordDeps, options: RecordOptions = {}): Recording {
  const steps = sweep(deps, options, Infinity);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

export interface RecordAsyncOptions extends RecordOptions {
  /** Called at the end of each slice, and once more when everything is analysed. */
  onProgress?: (done: number, total: number) => void;
  /** Stops the sweep at the next slice boundary. The promise rejects with an `AbortError`. */
  signal?: AbortSignal;
  /**
   * How long to work before giving the page a turn. Default 10ms, which leaves room for a
   * frame. A single unit of work is never interrupted, so a slice can run over by one.
   */
  sliceMs?: number;
}

/**
 * `recordPage`, giving the page a turn every few milliseconds.
 *
 * The two share every line that decides anything, so they cannot disagree about a page
 * that holds still. A page that changes during the sweep is read as it is when each
 * element's turn comes, and an element removed before its turn is left out.
 *
 * Every probe is inserted and removed within one unit of work, so there is nothing of
 * xray's in the page between slices, including after an abort.
 */
export async function recordPageAsync(deps: RecordDeps, options: RecordAsyncOptions = {}): Promise<Recording> {
  const { onProgress, signal, sliceMs = 10 } = options;
  const stopIfAborted = () => {
    // Not `signal.throwIfAborted()`, which throws whatever `abort()` was given.
    if (signal?.aborted) throw new DOMException('The sweep was aborted.', 'AbortError');
  };

  stopIfAborted();
  const settled = deps.resolver.untilSettled();
  if (settled) {
    await settled;
    stopIfAborted();
  }
  const steps = sweep(deps, options, sliceMs);
  for (;;) {
    const until = performance.now() + sliceMs;
    let step: Step;
    do {
      const next = steps.next();
      if (next.done) return next.value;
      step = next.value;
    } while (!step.heavy && performance.now() < until);

    if (step.total !== null) onProgress?.(step.done, step.total);
    await nextTask();
    stopIfAborted();
  }
}

/**
 * Resolves in a new task, so input, rendering and the app's own work can go first.
 *
 * A message rather than `setTimeout`, which browsers clamp to 4ms once nested and to a
 * second in a background tab, and rather than `scheduler.yield()`, whose continuation
 * jumps ahead of whatever else was waiting.
 */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

/** An element being swept, and what became of it. */
interface Job {
  el: Element;
  where: Attribution;
  report?: ElementReport;
  failure?: string;
}

/** `sliceMs` is how long a unit of work that can be cut short should take. */
function* sweep(deps: RecordDeps, options: RecordOptions, sliceMs: number): Generator<Step, Recording> {
  const started = Date.now();
  const root = options.root ?? document.body;
  const perSource = options.perSource ?? 3;
  const maxElements = options.maxElements ?? 2000;
  const minSeverity = options.minSeverity ?? 'low';

  const elements: Element[] = [];
  const skipped: Skipped[] = [];
  const truncated = yield* walk(root, elements, maxElements, deps.ignores, skipped);
  const ignored = skipped.length ? yield* summarise(skipped) : null;

  // Group first, analyse second. Counting what shares a source location is a
  // string compare; analysing is a cascade walk, and the whole point of sampling
  // is to not do the expensive half a thousand times for one line of JSX.
  //
  // Attribution is kept per element rather than per group. A group is "everything
  // from this JSX line", which includes a component's shadow children — and those
  // are reported against the line with `exact: false`, so they must not inherit
  // the flag from whichever member happened to create the group.
  const groups = new Map<string, Job[]>();
  for (const [i, el] of elements.entries()) {
    const where = attribute(el);
    const group = groups.get(where.key);
    if (group) group.push({ el, where });
    else groups.set(where.key, [{ el, where }]);
    if (i % WALK_CHUNK === WALK_CHUNK - 1) yield GATHERING;
  }
  const chosen = [...groups.values()].flatMap((members) => members.slice(0, perSource));

  const seenVariants = deps.resolver.axes.map(() => new Set<string>());
  /** Elements finished with, whether or not there turned out to be anything to analyse. */
  let settled = 0;
  const step = (heavy = false): Step => ({ done: settled, total: chosen.length, heavy });

  /** Analyse one element. Hands back what has to be rendered first, if anything does. */
  function* attempt(job: Job, putOff: boolean): Generator<Step, RenderWant[]> {
    const { el } = job;
    for (let probes = 0; ; ) {
      yield step();
      // Gone since the sweep started. There is nothing to read off it, and nothing left
      // on the page to fix.
      if (!bare(el).isConnected && bare(root).isConnected) return [];
      try {
        job.report = analyseElement(el, deps.collectedFor(el), deps.resolver, {
          ...deps.analyseOptions,
          signature: false,
          deferProbes: putOff && probes < MAX_DEFERRED,
        });
        deps.resolver.axes.forEach((axis, i) => {
          const label = activeVariant(el, axis)?.label;
          if (label) seenVariants[i]!.add(label);
        });
        return [];
      } catch (error) {
        if (error instanceof RenderNeeded) return error.wants;
        if (error instanceof ProbeNeeded) {
          // Restyling a large page is slow enough that two probe passes back to back, on
          // top of whatever else was in the slice, would be a dropped frame or three. A
          // slice to itself, then analyse the element again from the top: nothing carries
          // over from before the yield, so a page that changed in between is read as it
          // now is.
          probes++;
          yield step(true);
          try {
            error.run();
          } catch {
            probes = MAX_DEFERRED; // Fails the same way inline, where it is reported.
          }
          yield step(true);
          continue;
        }
        // One bad element must not cost the whole sweep. Record it and move on.
        job.failure = `Failed to analyse ${describe(el)}: ${error instanceof Error ? error.message : String(error)}`;
        return [];
      }
    }
  }

  // An element with a rule of its own for another variant has to be seen in that variant,
  // which restyles the page. So those are set aside until it is known which they all are.
  let waiting: Job[] = chosen;
  for (let renders = 0; waiting.length; renders++) {
    const again: Job[] = [];
    const wants: RenderWant[] = [];
    for (const job of waiting) {
      const needed = yield* attempt(job, renders < MAX_RENDERS);
      if (needed.length) {
        again.push(job);
        wants.push(...needed);
      } else settled++;
    }
    if (wants.length) {
      try {
        for (const heavy of deps.resolver.render(wants, sliceMs)) yield step(heavy);
      } catch {
        renders = MAX_RENDERS; // As above.
      }
    }
    waiting = again;
  }

  // In the order they are on the page, not the order they were finished in.
  const aggregate = new Map<string, RecordedFinding>();
  const warnings = new Set<string>();
  let analysed = 0;
  for (const [i, { el, where, report, failure }] of chosen.entries()) {
    if (i % WALK_CHUNK === WALK_CHUNK - 1) yield step();
    if (failure) warnings.add(failure);
    if (!report) continue;
    analysed++;
    for (const warning of report.warnings) warnings.add(warning);

    for (const finding of report.findings) {
      if (!atLeast(finding.severity, minSeverity)) continue;
      const flat = flatten(finding, where, describe(el));
      // Keyed per source *location*, so a report is a work list: `padding: 8px`
      // on four different lines is four rows to go and fix. The baseline diff
      // collapses these to file level itself, because that is the granularity
      // that survives editing — the two groupings are not the same job.
      const key = [where.key, flat.line, flat.prop, flat.kind, flat.token ?? '', flat.computed].join('|');
      const hit = aggregate.get(key);
      if (hit) hit.elements++;
      else aggregate.set(key, flat);
    }
  }

  // Its own slice end, so that a progress bar is always told it is full.
  yield { done: chosen.length, total: chosen.length, heavy: true };

  const findings = [...aggregate.values()].sort(
    (a, b) =>
      severityRank(a.severity) - severityRank(b.severity) ||
      (a.file ?? '').localeCompare(b.file ?? '') ||
      (a.line ?? 0) - (b.line ?? 0) ||
      a.prop.localeCompare(b.prop),
  );

  const totals: Record<Severity, number> = { high: 0, medium: 0, low: 0, ok: 0 };
  for (const finding of findings) totals[finding.severity]++;

  return {
    version: RECORDING_VERSION,
    url: location.href,
    createdAt: new Date().toISOString(),
    // Findings are relative to the variant that was applied while sweeping, so a
    // recording is only comparable against one taken in the same variant. Read
    // from the elements actually swept, not from the document root: theme and
    // density are nearly always declared on a provider inside the page, and a
    // page may legitimately contain more than one.
    axes: deps.resolver.axes.map((axis, i) => {
      const seen = [...seenVariants[i]!];
      return {
        name: axis.name,
        variants: axis.variants.map((v) => v.label),
        active: seen.length === 1 ? seen[0]! : seen.length > 1 ? 'mixed' : null,
      };
    }),
    scanned: {
      elements: elements.length,
      analysed,
      locations: groups.size,
      truncated,
      durationMs: Date.now() - started,
    },
    findings,
    totals,
    warnings: [...warnings],
    ...(ignored ? { ignored } : {}),
  };
}
