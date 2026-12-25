/**
 * Client entry. Owns the hover loop, the stylesheet model and the hotkey.
 *
 * Two rules run through all of it: never break the host app, and never report
 * something we are not sure about. A dev tool that corrupts the page it inspects
 * gets uninstalled, and one that cries wolf gets ignored.
 */

import {
  formatHotkey,
  matchesChord,
  parseHotkey,
  shouldPreventDefault,
  type Chord,
} from '../shared/hotkey.js';
import type { XrayApi, XrayDiagnostics } from '../shared/api.js';
import { AXIS_MIN_TOKENS, type ClientConfig, type RuntimeConfig } from '../shared/types.js';
import { formatRecording, type FormatOptions, type Recording } from '../shared/recording.js';
import { analyseElement } from './analyse.js';
import { collectRules, native, type Collected } from './cssom.js';
import { IGNORE_ATTRIBUTE, Ignores } from './ignore.js';
import { createOverlay, type OverlayHost } from './overlay.js';
import { ignoredIn, recordPage, recordPageAsync, type RecordAsyncOptions, type RecordDeps, type RecordOptions } from './record.js';
import { classify } from './ui/changes.js';
import { blur, isContentEditable } from './ui/dom.js';
import { groupFindings } from './ui/findings.js';
import type { Scan, ScanResult } from './ui/list.js';
import { stepFrom, type Step } from './ui/navigate.js';
import type { PanelView } from './ui/panel.js';
import { Shields } from './ui/shields.js';
import { isProblem, tally, type Tally } from './ui/verdicts.js';
import {
  activeVariant,
  bare,
  configuredAxis,
  isTooling,
  matchesVariant,
  parentOf,
  surveyAxes,
  tokenNamesInScope,
  TokenResolver,
  unmentioned,
  UNSURE,
  type Axis,
  type DismissedAxis,
} from './tokens.js';

/** A document or shadow root: both own stylesheets, and both scope selectors. */
type StyleRoot = Document | ShadowRoot;

export interface DismissedAxisReport {
  name: string;
  variants: string[];
  tokens: number;
  why: string;
}

export interface Diagnostics {
  active: boolean;
  rules: number;
  tokensInScope: number;
  /** Firefox has historically not enumerated custom properties. */
  enumeratesCustomProperties: boolean;
  axes: { name: string; variants: string[]; tokens: number }[];
  /**
   * What looks like an axis and is not checked as one, and why. Empty is the normal
   * case. One that moves too few tokens to clear `axisMinTokens` is a candidate for
   * lowering the option. One you configured is here when no rule mentions it.
   */
  dismissedAxes: DismissedAxisReport[];
  unreadableStylesheets: string[];
  /** Stylesheets that follow the system colour scheme in a way xray could not model, and why. */
  unmodelledScheme: { sheet: string; why: string }[];
  shadowRoots: number;
  /** What `data-xray-ignore` and the `ignore` option leave out of the page now. */
  ignored: XrayDiagnostics['ignored'];
}

type ElementReport = PanelView['report'];

/** A report, and what had to be true of the page for it to still hold. */
interface CachedReport {
  report: ElementReport;
  /** Axes and classes up the tree. A change here moves token values. */
  theme: string;
  /** Inline styles, whether it is ignored, and pointer or focus state. A change here moves only this element. */
  state: string;
}

const STEP_KEYS: Record<string, Step> = {
  ArrowUp: 'parent',
  ArrowDown: 'child',
  ArrowLeft: 'previous',
  ArrowRight: 'next',
};

/** Long enough for a burst of changes to finish, short enough to feel like the same event. */
const SETTLE_MS = 120;
/** How often to ask whether a page that was being scrolled is still yet. */
const STILL_MS = 50;
/**
 * How many scans the page may cause before xray waits to be asked.
 *
 * Each waits for twice as long a quiet spell as the one before, starting from `SETTLE_MS`.
 * There is no earning them back: a page that inserts a stylesheet every few seconds would
 * otherwise be scanned for as long as xray is open, however slowly it went about it.
 */
const PAGE_SCANS = 5;
/** How far off a scan the page caused can be before the totals admit to being out of date. */
const PATIENCE_MS = 500;
/** How long to wait for the key that exited xray to come up. Longer than anyone taps one. */
const RELEASE_MS = 1000;
/** How much of the progress shown is the sweep. The rest is tying findings to elements. */
const SWEEP_SHARE = 80;

/** Who asked for a scan. The page's own requests are rationed. */
type Cause = 'person' | 'page';

/**
 * Everything a press is made of besides the click. See `onPress`.
 *
 * These, the click and the keys are heard on the window, on the way down. The document is
 * where libraries listen, and `stopPropagation()` does not reach a listener on the same node:
 * a menu that watches for an outside press or for Esc would hear every one of xray's.
 */
const PRESS_EVENTS = [
  'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'dblclick', 'auxclick', 'contextmenu',
] as const;

class Xray implements XrayApi {
  /** One rule model per style root; shadow roots scope their own selectors. */
  private roots = new Map<StyleRoot, Collected>();
  private resolver: TokenResolver | null = null;
  /** Component variants that have the shape of an axis. */
  private components: DismissedAxis[] = [];
  private overlay: OverlayHost | null = null;
  private shields: Shields | null = null;
  private observer: MutationObserver | null = null;
  private current: Element | null = null;
  private pinned = false;
  /** What the mouse is over, tracked while pinned too, so unpinning can resume there. */
  private under: Element | null = null;
  private touching = false;
  /** What the pointer went down on, while it may still turn into a press. */
  private pressed: EventTarget | null = null;
  /** That press has been answered without waiting for its click. */
  private answered = false;
  /** Ends the wait for the key that exited xray, when there is one. */
  private stopWaiting: (() => void) | null = null;
  /** Keys whose press xray used, and so whose release is not the page's either. */
  private held = new Set<string>();
  /** Whether Tab has already been used to come in from the page since xray started, or since the last pin. */
  private entered = false;
  /** Weak, so a report never keeps an element the page has thrown away. */
  private reports = new WeakMap<Element, CachedReport>();
  private frame = 0;
  private moveFrame = 0;
  private againTimer = 0;
  private refreshTimer = 0;
  private refreshCause: Cause = 'page';
  /** Sweeps in flight, ours and any `recordAsync` caller's. */
  private sweeps = new Set<AbortController>();
  private scanTimer = 0;
  private scanCause: Cause = 'page';
  /** Scans the page has caused since anybody last asked for one. */
  private pageScans = 0;
  /** When the page first asked for the scan now waiting. */
  private waitingSince = 0;
  /** What the toolbar says about the scan. */
  private said: Scan | null = null;
  private result: ScanResult | null = null;
  /** The page has changed since the running scan started, or since the last one with no other due soon. */
  private stale = false;
  private reportedError = false;
  active = false;

  private readonly ignores: Ignores;

  constructor(private options: RuntimeConfig) {
    this.ignores = new Ignores(options.ignore);
  }

  // ---------------------------------------------------------------- stylesheets

  private collectedFor(el: Element): Collected {
    const root = native(el, 'getRootNode').call(el) as StyleRoot;
    const usable: StyleRoot = 'styleSheets' in root ? root : document;
    const hit = this.roots.get(usable);
    if (hit) return hit;
    const collected = collectRules(usable);
    this.roots.set(usable, collected);
    return collected;
  }

  private get document(): Collected {
    return this.roots.get(document) ?? this.collectedFor(document.documentElement);
  }

  /**
   * Drop every cache. Cheap: collection is milliseconds, and staleness is worse.
   *
   * Any sweep in flight is reading the caches being dropped, so it is aborted, and the
   * overlay scans the page again.
   */
  refresh(): void {
    this.rebuild('person');
  }

  /**
   * The stylesheets have changed, in a way that xray may not have been able to see.
   *
   * Reading them all again is only worth it while someone is looking, or while a sweep is
   * reading them. Otherwise forget the resolver, which is what makes the next `inspect()` or
   * `record()` collect afresh. `start()` always does.
   */
  invalidate(): void {
    if (this.active || this.sweeps.size) this.refresh();
    else {
      this.resolver?.release();
      this.resolver = null;
    }
  }

  private rebuild(cause: Cause): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = 0;
    this.refreshCause = 'page';
    this.abortSweeps();
    this.roots.clear();
    this.reports = new WeakMap();
    const collected = this.document;
    // Configured axes opt out of the "which tokens does this move" filter: if you named
    // it, we assume every token might depend on it.
    const found = this.options.axes
      ? { axes: this.configuredAxes(collected).filter((axis) => axis.variants.length), dismissed: [] }
      : surveyAxes(collected, this.options.axisMinTokens);
    const { axes } = found;
    this.components = found.dismissed;
    this.resolver = new TokenResolver(collected, axes);
    this.watch();
    if (this.current) this.render(this.current);
    this.scheduleScan(cause);
  }

  private configuredAxes(collected: Collected): Axis[] {
    return (this.options.axes ?? []).map((values, i) => configuredAxis(`axis${i + 1}`, values, collected.tokenNames));
  }

  private scheduleRefresh(cause: Cause): void {
    if (cause === 'person') this.refreshCause = cause;
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => this.rebuild(this.refreshCause), 50) as unknown as number;
  }

  // ---------------------------------------------------------------- lifecycle

  toggle(): void {
    this.active ? this.stop() : this.start();
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.stopWaiting?.();
    this.refresh();
    const [hotkey] = this.options.hotkeys;
    this.overlay = createOverlay({
      resolver: () => this.resolver!,
      exitKey: hotkey ? formatHotkey(hotkey, IS_APPLE) : 'Esc',
      onFlip: () => this.reinspect(),
      onStep: (step) => this.step(step),
      onClose: () => this.letGo(null),
      onChoose: (el) => this.hold(el),
      onRescan: () => this.rescan(),
      onExit: () => this.stop(),
    });

    this.shields = new Shields(this.overlay.root.querySelector('.layer')!, isOffLimits);
    document.addEventListener('mousemove', this.onMove, true);
    window.addEventListener('click', this.onClick, true);
    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('keyup', this.onKeyUp, true);
    for (const type of PRESS_EVENTS) {
      window.addEventListener(type, this.onPress, { capture: true, passive: type.startsWith('touch') });
    }
    window.addEventListener('scroll', this.onReposition, true);
    // A resize can change which media queries match, and collection baked the
    // old answer in. Re-collect rather than report against a stale cascade.
    window.addEventListener('resize', this.onResize);
    COLOUR_SCHEME.addEventListener('change', this.onResize);

    // Catches CSS-in-JS inserting sheets at runtime. Dev-time edits arrive via
    // the HMR hook instead, which is why characterData is not observed here.
    this.observer = new MutationObserver((records) => this.onMutations(records));
    this.watch();
    this.scheduleScan('person', 0);
  }

  /**
   * Point the observer at the page, for what can matter under the axes there are now.
   *
   * Observing a node again replaces what it was observed for, so this can run whenever
   * the axes or the known shadow roots change.
   */
  private watch(): void {
    if (!this.observer) return;
    const axes = (this.resolver?.axes ?? []).flatMap((axis) => axis.variants);
    const attributeFilter = [...new Set(['class', 'style', IGNORE_ATTRIBUTE, ...axes.filter((v) => v.kind === 'attr').map((v) => v.name)])];
    for (const root of new Set<Node>([document, ...this.roots.keys()])) {
      this.observer.observe(root, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter });
    }
    this.shields?.sync([document, ...this.roots.keys()]);
  }

  private onMutations(records: MutationRecord[], cause: Cause = 'page'): void {
    if (!records.length) return;
    const change = classify(records, this.resolver?.axes ?? []);
    // The page may have moved the element we are pointing at, or removed it.
    if (change.moved) {
      this.onReposition();
      this.shields?.sync();
    }
    if (change.sheets) this.scheduleRefresh(cause);
    if (change.theme) {
      this.abortSweeps();
      this.scheduleScan(cause);
      // `.compact` arriving on an element that is `.dark` already is how it comes out that
      // the two are not alternatives, and then the axes were read wrongly.
      const mixed = (this.resolver?.axes ?? []).some((axis) =>
        records.some(({ type, target }) => type === 'attributes' && axis.variants.filter((v) => matchesVariant(target as Element, v)).length > 1),
      );
      if (mixed) this.scheduleRefresh(cause);
    } else if (change.content) {
      // Findings so far are still findings, so a scan that is under way may finish, and then
      // looks again. Many pages change as xray starts, if only to say that it has.
      if (this.said?.state === 'scanning' && !this.scanTimer) this.stale = true;
      // With none left to give, saying so once is enough.
      else if (!this.stale || this.pageScans < PAGE_SCANS) this.scheduleScan(cause);
    }
  }

  /** Take in whatever has changed so far, rather than when the observer gets round to it. */
  private catchUp(cause?: Cause): void {
    this.onMutations(this.observer?.takeRecords() ?? [], cause);
  }

  stop(): void {
    this.active = false;
    this.stopWaiting?.();
    this.pinned = false;
    this.current = null;
    this.under = null;
    this.entered = false;
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.moveFrame);
    this.moveFrame = 0;
    clearTimeout(this.againTimer);
    clearTimeout(this.refreshTimer);
    this.refreshTimer = 0;
    clearTimeout(this.scanTimer);
    this.scanTimer = 0;
    this.abortSweeps();
    this.result = null;
    this.stale = false;
    this.pageScans = 0;
    this.said = null;
    document.removeEventListener('mousemove', this.onMove, true);
    window.removeEventListener('click', this.onClick, true);
    window.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('keyup', this.onKeyUp, true);
    this.held.clear();
    this.pressed = null;
    for (const type of PRESS_EVENTS) window.removeEventListener(type, this.onPress, true);
    window.removeEventListener('scroll', this.onReposition, true);
    window.removeEventListener('resize', this.onResize);
    COLOUR_SCHEME.removeEventListener('change', this.onResize);
    this.observer?.disconnect();
    this.observer = null;
    this.shields?.destroy();
    this.shields = null;
    this.overlay?.destroy();
    this.overlay = null;
    this.resolver?.release();
    // The page may have thrown a component away, and this would keep it alive.
    for (const root of this.roots.keys()) if (root !== document) this.roots.delete(root);
  }

  // ---------------------------------------------------------------- inspection

  /** Analyse an element without the overlay — usable straight from the console. */
  inspect(el: Element): ElementReport {
    if (!this.resolver) this.refresh();
    const report = analyseElement(el, this.collectedFor(el), this.resolver!, {
      lengthTolerance: this.options.lengthTolerance,
      colorTolerance: this.options.colorTolerance,
    });
    return { ...report, ignored: this.ignores.describe(el) };
  }

  /**
   * Sweep the page and aggregate by source location.
   *
   * Works with the overlay off, which is what lets an E2E test or the CLI call it
   * on a page nobody is looking at.
   */
  record(options: RecordOptions = {}): Recording {
    if (!this.resolver) this.refresh();
    return recordPage(this.recordDeps(), options);
  }

  /**
   * `record()` without holding the page up: the same recording, worked out a few
   * milliseconds at a time so that input and rendering go first.
   *
   * Pass `signal` to stop it and `onProgress` to follow it. The promise also rejects with
   * an `AbortError` when `refresh()`, `stop()` or a change of theme or density overtakes
   * the sweep, because half of what it had read would no longer be true.
   */
  async recordAsync(options: RecordAsyncOptions = {}): Promise<Recording> {
    // A change made just before this call is not one that overtook it.
    this.catchUp();
    if (!this.resolver) this.refresh();
    const { signal } = options;
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) abort();
    signal?.addEventListener('abort', abort, { once: true });
    this.sweeps.add(controller);
    try {
      return await recordPageAsync(this.recordDeps(), { ...options, signal: controller.signal });
    } finally {
      this.sweeps.delete(controller);
      signal?.removeEventListener('abort', abort);
    }
  }

  /** `onElement` hears about each element as a sweep gets to it. */
  private recordDeps(onElement?: (el: Element) => void): RecordDeps {
    return {
      resolver: this.resolver!,
      collectedFor: (el) => {
        onElement?.(el);
        return this.collectedFor(el);
      },
      analyseOptions: {
        lengthTolerance: this.options.lengthTolerance,
        colorTolerance: this.options.colorTolerance,
      },
      ignores: this.ignores,
    };
  }

  /**
   * `record()` as text, for reading in a console rather than parsing.
   *
   * Takes both sets of options: `perFile` shapes the output, everything else
   * shapes the sweep, and passing the whole object to only one of them silently
   * ignored half of it.
   */
  report(options: RecordOptions & Pick<FormatOptions, 'perFile'> = {}): string {
    return formatRecording(this.record(options), { perFile: options.perFile });
  }

  /** What xray can and cannot see. The first thing to check when output looks wrong. */
  diagnose(): Diagnostics {
    if (!this.resolver) this.refresh();
    const collected = this.document;
    const enumerated = tokenNamesInScope(document.body, []);
    return {
      active: this.active,
      rules: collected.rules.length,
      tokensInScope: enumerated.length || collected.tokenNames.length,
      enumeratesCustomProperties: enumerated.length > 0,
      axes: (this.resolver?.axes ?? []).map((a) => ({
        name: a.name,
        variants: a.variants.map((v) => v.label),
        tokens: a.tokens.size,
      })),
      dismissedAxes: this.dismissedAxes(),
      unreadableStylesheets: collected.skippedSheets,
      unmodelledScheme: this.resolver?.unmodelledScheme ?? [],
      shadowRoots: this.roots.size - (this.roots.has(document) ? 1 : 0),
      ignored: document.body ? ignoredIn(document.body, this.ignores) : { elements: 0, by: [] },
    };
  }

  /**
   * Axes that were dismissed, most of them by the token threshold.
   *
   * The threshold has to reject state classes, and nothing in a stylesheet tells a
   * two-token dark mode apart from a two-token promo modifier. So rather than
   * guess, say what was dismissed: a missed axis otherwise shows up as values
   * reported as constant "drift", which looks like an answer rather than a gap.
   */
  private dismissedAxes(): DismissedAxisReport[] {
    const collected = this.document;
    const describe = (axis: Axis, tokens: number, why: string) => ({
      name: axis.name,
      variants: axis.variants.map((v) => v.label),
      tokens,
      why,
    });
    if (this.options.axes) {
      // Nothing was inferred, but a typo in the option checks nothing, and says nothing.
      return this.configuredAxes(collected).flatMap((axis, i) => {
        if (!axis.variants.length) {
          const asked = this.options.axes![i]!.join(', ') || 'an empty list';
          return [describe(axis, 0, `configured as ${asked}, which names no class or attribute to switch`)];
        }
        const missing = unmentioned(axis, collected).map((v) => v.raw);
        const named = axis.variants.filter((v) => v.kind !== 'base').length;
        return missing.length < named ? [] : [describe(axis, 0, `configured, but no rule xray read mentions ${missing.join(' or ')}`)];
      });
    }
    const kept = new Set((this.resolver?.axes ?? []).map((a) => a.name));
    // From 2, not 1. A condition moving a single token is what the threshold
    // exists to reject and is never the near miss anyone wants to know about — and
    // on a Tailwind page there are dozens of them, which buried the one entry that
    // mattered under `shadow`, `blur` and `duration`.
    const { axisMinTokens } = this.options;
    const survey = surveyAxes(collected, 2);
    const small = survey.axes
      .filter((a) => !kept.has(a.name) && a.tokens.size < axisMinTokens)
      .map((a) => describe(a, a.tokens.size, `changes ${a.tokens.size} tokens, and axisMinTokens is ${axisMinTokens}`));
    // Something that only resets a few of a theme's own tokens is no gap: the theme has them.
    const covered = (token: string) => survey.axes.some((axis) => kept.has(axis.name) && axis.tokens.has(token));
    const unsure = survey.dismissed
      .filter(({ axis, why }) => why === UNSURE && axis.tokens.size < axisMinTokens && ![...axis.tokens].every(covered))
      .map(({ axis, why }) => describe(axis, axis.tokens.size, why));
    return [...small, ...unsure, ...this.components.map(({ axis, why }) => describe(axis, axis.tokens.size, why))];
  }

  // ---------------------------------------------------------------- the page scan

  private abortSweeps(): void {
    for (const sweep of this.sweeps) sweep.abort();
    this.sweeps.clear();
  }

  private say(scan: Scan): void {
    const { said } = this;
    // A page can be out of date many times over. Saying so again would redraw the list.
    if (scan.state !== 'scanning' && scan.state === said?.state) {
      if (scan.state !== 'done' || said.state !== 'done') return;
      if (scan.result === said.result && scan.stale === said.stale) return;
    }
    this.said = scan;
    this.overlay?.setScan(scan);
  }

  /** Scan once things settle. However many times this is called before then, once. */
  private scheduleScan(cause: Cause, delay = SETTLE_MS): void {
    if (!this.active || !this.overlay) return;
    if (cause === 'person') {
      this.scanCause = cause;
      this.pageScans = 0;
      this.say({ state: 'scanning', percent: null });
    } else {
      // One that somebody asked for is on its way, and the page does not get to put it off.
      if (this.scanTimer && this.scanCause === 'person') return;
      if (this.pageScans >= PAGE_SCANS) return this.goStale();
      delay = SETTLE_MS * 2 ** this.pageScans;
      const now = performance.now();
      if (!this.scanTimer) this.waitingSince = now;
      if (now + delay - this.waitingSince > PATIENCE_MS) this.goStale();
    }
    clearTimeout(this.scanTimer);
    this.scanTimer = setTimeout(() => this.startScan(), delay) as unknown as number;
  }

  private startScan(): void {
    if (this.scanCause === 'page') this.pageScans++;
    this.scanTimer = 0;
    this.scanCause = 'page';
    this.say({ state: 'scanning', percent: null });
    this.freshen();
    void this.scan();
  }

  /** The page has moved on, and no scan is about to catch up with it. */
  private goStale(): void {
    this.stale = true;
    this.say(this.result ? { state: 'done', result: this.result, stale: true } : { state: 'idle' });
    this.freshen();
  }

  /** The panel may be describing the element as it was before the page changed. */
  private freshen(): void {
    if (this.current && this.reports.has(this.current) && !this.isFresh(this.current)) this.render(this.current);
  }

  /** Someone asked, so start from nothing: whatever the page did may have moved anything. */
  private rescan(): void {
    this.rebuild('person');
  }

  private async scan(): Promise<void> {
    this.catchUp();
    if (this.scanTimer) return; // catching up found a reason to start again
    this.stale = false;
    const controller = new AbortController();
    const { signal } = controller;
    this.sweeps.add(controller);
    const progress = (from: number, share: number) => (done: number, total: number) => {
      if (!signal.aborted) this.say({ state: 'scanning', percent: Math.floor(from + (share * done) / Math.max(total, 1)) });
    };
    try {
      const analysed = new Set<Element>();
      const recording = await recordPageAsync(this.recordDeps((el) => analysed.add(el)), {
        signal,
        onProgress: progress(0, SWEEP_SHARE),
      });
      const page = await groupFindings(this.recordDeps(), analysed, signal, progress(SWEEP_SHARE, 100 - SWEEP_SHARE));
      this.catchUp();
      if (signal.aborted || !this.overlay) return;
      // Read twice, a moment apart. If the two disagree, the page moved in between.
      const counts = tally(recording.findings);
      const said = (list: Tally[]) => list.map((c) => c.text).join();
      if (said(page.counts) !== said(counts)) this.stale = true;
      // Something that was there to be read may be gone by its turn, along with what is wrong
      // with it. Findings are still findings, but finding nothing says nothing.
      if (!counts.some(isProblem)) {
        if (this.refreshTimer) return; // which scans again
        if (this.stale) return this.scheduleScan('page');
      }
      this.result = {
        ...page,
        counts,
        cappedAt: recording.scanned.truncated ? recording.scanned.elements : null,
        ignored: recording.ignored?.elements ?? 0,
        unread: recording.warnings.some((w) => w.startsWith('Failed to analyse')),
        // Written for someone looking at one element, and no news on a whole page.
        warnings: recording.warnings.filter((w) => !w.startsWith('This element')),
      };
      // Out of date only where that is not about to be put right.
      const moved = this.stale;
      this.stale = false;
      if (moved) this.scheduleScan('page');
      this.say({ state: 'done', result: this.result, stale: this.stale });
      // Shadow roots are found by scanning, and changes inside them count too.
      this.watch();
    } catch (error) {
      if (signal.aborted) return;
      this.result = null;
      this.say({ state: 'failed' });
      console.error('[xray] failed to scan the page', error);
    } finally {
      this.sweeps.delete(controller);
    }
  }

  // ---------------------------------------------------------------- reports

  /** An axis was flipped, so every report describes a variant that is no longer showing. */
  private reinspect(): void {
    this.reports = new WeakMap();
    // The flip was asked for, so the scan it causes is not counted against the page.
    this.catchUp('person');
    this.abortSweeps();
    if (this.current) this.render(this.current);
    this.scheduleScan('person');
  }

  private isFresh(el: Element): boolean {
    const hit = this.reports.get(el);
    return !!hit && hit.theme === this.themeOf(el) && hit.state === stateOf(el);
  }

  /**
   * The report for an element, reused while nothing it depends on has changed.
   *
   * The page can switch its own theme or toggle a class at any moment, and nothing
   * tells us. Rather than show an answer that has quietly stopped being true, a hit
   * is only a hit when the context it was computed in still matches.
   *
   * One that leaves something out because the page is being scrolled is not kept at all.
   */
  private reportFor(el: Element): ElementReport {
    const hit = this.reports.get(el);
    if (hit) {
      const theme = this.themeOf(el);
      if (hit.theme === theme && hit.state === stateOf(el)) return hit.report;
      // The resolver remembers each element's scope as well, and it is as stale.
      if (hit.theme !== theme) this.resolver?.invalidate();
    }
    const report = this.inspect(el);
    const passing = this.resolver?.passing;
    if (passing) {
      this.reports.delete(el);
      this.renderAfter(passing);
      return report;
    }
    this.reports.set(el, { report, theme: this.themeOf(el), state: stateOf(el) });
    return report;
  }

  /** Go over whatever is showing again, once the reason for leaving something out is gone. */
  private renderAfter(stands: () => boolean): void {
    clearTimeout(this.againTimer);
    // Asked rather than told, as a scroller that is taken off the page never says it stopped.
    this.againTimer = setTimeout(() => {
      if (stands()) this.renderAfter(stands);
      else if (this.current) this.render(this.current);
    }, STILL_MS) as unknown as number;
  }

  private themeOf(el: Element): string {
    const axes = (this.resolver?.axes ?? []).map((axis) => activeVariant(el, axis)?.raw ?? '');
    const classes: string[] = [];
    // Sorted, because probing an axis can put a class back in a different position.
    for (let node: Element | null = el; node; node = parentOf(node)) {
      classes.push([...bare(node).classList].sort().join(' '));
    }
    return `${axes.join('|')}\n${classes.join('\n')}`;
  }

  private render(el: Element): void {
    if (!this.overlay) return;
    if (!bare(el).isConnected) {
      this.clear();
      return;
    }
    try {
      this.overlay.show(this.reportFor(el), el, this.pinned);
    } catch (error) {
      // An overlay that throws must not take the app's event handling with it.
      this.overlay.showError(describeError(error), el, this.pinned);
      if (!this.reportedError) {
        this.reportedError = true;
        console.error('[xray] failed to analyse an element', error);
      }
    }
  }

  // ---------------------------------------------------------------- pinning

  /**
   * Pin the overlay to an element, as clicking it would, starting xray first if need be.
   *
   * Asking again for the element that is pinned leaves it pinned, where a click would let it
   * go: a caller says what it wants, and cannot always see what there is.
   */
  pin(el: Element): void {
    // Anyone can call this with anything, and a `querySelector` that found nothing is common.
    if (!(el instanceof Element) || !bare(el).isConnected || bare(el).ownerDocument !== document || isOffLimits(el)) return;
    this.start();
    if (this.overlay) this.hold(el);
  }

  /** Let go of the pinned element, as Esc would. xray stays active. */
  unpin(): void {
    if (this.pinned) this.letGo(this.touching ? null : this.under);
  }

  private hold(el: Element): void {
    cancelAnimationFrame(this.frame);
    if (!this.pinned) this.entered = false;
    this.pinned = true;
    this.current = el;
    this.render(el);
  }

  /** Back to following the pointer, starting from `next` when there is something there. */
  private letGo(next: Element | null): void {
    this.pinned = false;
    if (next && bare(next).isConnected) {
      this.current = next;
      this.render(next);
    } else {
      this.clear();
    }
  }

  private clear(): void {
    this.pinned = false;
    this.current = null;
    this.overlay?.hide();
  }

  private step(step: Step): void {
    if (!this.pinned || !this.current) return;
    const next = stepFrom(this.current, step);
    if (!next) return;
    const { top, right, bottom, left } = bare(next).getBoundingClientRect();
    if (bottom <= 0 || right <= 0 || top >= window.innerHeight || left >= window.innerWidth) {
      bare(next).scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    }
    this.hold(next);
  }

  // ---------------------------------------------------------------- events

  /**
   * What an event is about. `composedPath` sees through shadow boundaries; `event.target`
   * would be retargeted to the host and every web component would read as one box.
   */
  private targetOf(event: Event): EventTarget | null {
    const target = event.composedPath()[0] ?? event.target;
    return (target && this.shields?.under(event, target)) ?? target;
  }

  private onMove = (event: MouseEvent): void => {
    const target = this.targetOf(event);
    if (!(target instanceof Element)) return;
    this.under = isOffLimits(target) ? null : target;
    if (this.pinned || !this.under) return;
    if (target === this.current) return;
    this.current = target;
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      if (this.current === target) this.render(target);
    });
  };

  /**
   * The parts of a press before and after the click.
   *
   * Blocking only the click let the page act on the rest of it: menus that open on
   * pointerdown opened, native selects dropped down, and focus moved. Touch
   * listeners stay passive, so the page still scrolls under a finger.
   *
   * Only what a person does is xray's. An app that presses its own button, to download a
   * file or to ask for one, is not somebody pointing at it, and has to go on working.
   */
  private onPress = (event: Event): void => {
    if (!event.isTrusted) return;
    if (event.type === 'pointerdown') {
      this.touching = (event as PointerEvent).pointerType === 'touch';
      this.overlay?.setTouch(this.touching);
    }
    const target = this.targetOf(event);
    if (event.type === 'pointerdown') {
      this.pressed = (event as PointerEvent).button === 0 ? target : null;
      this.answered = false;
    }
    if (target instanceof Element && isOffLimits(target)) return;
    event.stopImmediatePropagation();
    // A disabled control is sent no click, so its press is over when the pointer lifts.
    if (event.type === 'pointerup' && (event as PointerEvent).button === 0 && target === this.pressed) {
      if (target instanceof Element && isDisabled(target)) {
        this.answered = true;
        this.choose(target);
      }
    }
    // A middle click opens a link in a tab. The browser's own menu stays, for Inspect.
    if (event.type === 'auxclick') event.preventDefault();
    if (event.type !== 'mousedown' || (event as MouseEvent).button !== 0) return;
    event.preventDefault();
    // Preventing the default also keeps focus where it was. Pressing elsewhere
    // would have taken it out of a field, and arrow keys belong to the field
    // for as long as it has focus.
    const focused = deepActiveElement();
    // A frame that already had it would keep it, and every key with it.
    if (focused instanceof HTMLElement && (isEditable(focused) || bare(focused).localName === 'iframe')) blur(focused);
  };

  private onClick = (event: MouseEvent): void => {
    if (!event.isTrusted) return; // see `onPress`
    const target = this.targetOf(event);
    if (target instanceof Element && isOffLimits(target)) return;
    consume(event);
    // In a browser that does send one for a disabled control. A click with no detail is the
    // keyboard's, and no pointer went before it.
    if (this.answered && event.detail) return;
    if (target instanceof Element) this.choose(target);
  };

  /** An element was pressed: pin it, or let it go if it was pinned already. */
  private choose(target: Element): void {
    if (this.pinned && target === this.current) this.letGo(this.touching ? null : target);
    else this.hold(target);
  }

  private onKey = (event: KeyboardEvent): void => {
    if (!event.isTrusted) return; // see `onPress`
    this.overlay?.setTouch(false); // there is a keyboard after all
    if (event.key === 'Escape') {
      if (this.overlay?.back()) {
        // Out of the list, or back to it. The pin and xray itself are further out.
      } else if (this.pinned) this.unpin();
      else this.stop();
      this.take(event);
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const target = event.composedPath()[0] ?? event.target;
    if (isEditable(target)) return;

    if (this.overlay?.listKey(event.key)) {
      this.take(event);
      return;
    }
    const step = STEP_KEYS[event.key];
    if (step && this.pinned) {
      this.take(event);
      this.step(step);
      return;
    }
    // The overlay is last in the document, so reaching it by tabbing would mean
    // going through the whole page. The first Tab after pinning goes straight in,
    // and only the first, so the page never becomes unreachable from there. The same goes
    // for the page totals when nothing is pinned.
    if (event.key === 'Tab' && !this.entered && this.overlay) {
      const ours = target instanceof Element && isOurs(target);
      if (ours && !(this.pinned && this.overlay.inList())) return;
      if (!this.pinned) this.overlay.focusTotals();
      else if (!this.overlay.focusPanel()) return;
      this.entered = true;
      this.take(event);
    }
  };

  /** The page hears nothing of a key that did something here: not the press, and not the release. */
  private take(event: KeyboardEvent): void {
    consume(event);
    if (this.active) this.held.add(event.code);
    else this.awaitRelease(event.code);
  }

  /**
   * The key that exits is still down when everything here has been taken away, so its release
   * needs a listener that outlives the rest. It goes with the release, or after a second if
   * the release went to another window.
   */
  private awaitRelease(code: string): void {
    const onRelease = (event: KeyboardEvent) => {
      if (event.code !== code) return;
      consume(event);
      this.stopWaiting?.();
    };
    const timer = setTimeout(() => this.stopWaiting?.(), RELEASE_MS);
    window.addEventListener('keyup', onRelease, true);
    this.stopWaiting = () => {
      clearTimeout(timer);
      window.removeEventListener('keyup', onRelease, true);
      this.stopWaiting = null;
    };
  }

  private onKeyUp = (event: KeyboardEvent): void => {
    if (this.held.delete(event.code)) consume(event);
  };

  /** Scrolling moves the element, it does not change its styles. Do not re-analyse. */
  private onReposition = (): void => {
    if (!this.current || this.moveFrame) return;
    this.moveFrame = requestAnimationFrame(() => {
      this.moveFrame = 0;
      if (!this.current || !this.overlay) return;
      if (bare(this.current).isConnected) this.overlay.reposition(this.current);
      else this.clear();
    });
  };

  private onResize = (): void => {
    this.scheduleRefresh('person');
    this.onReposition();
  };
}

/**
 * Inside something the pointer has to leave alone: xray itself, or a dev server's overlay.
 *
 * A press there is let through as well, so that the overlay's own buttons go on working.
 */
function isOffLimits(el: Element): boolean {
  for (let node: Element | null = el; node; node = parentOf(node)) {
    if (isTooling(node)) return true;
  }
  return false;
}

/**
 * Anything xray injected: the overlay host and probe hosts.
 *
 * Walks up through shadow hosts rather than using `closest`, which stops at the
 * boundary — the overlay lives in its own shadow root, so a `closest` check from
 * a node inside it finds nothing and the overlay starts inspecting itself.
 */
function isOurs(el: Element): boolean {
  for (let node: Element | null = el; node; node = parentOf(node)) {
    if (bare(node).hasAttribute('data-xray')) return true;
  }
  return false;
}

/**
 * Keep an event from the page and from the browser.
 *
 * The browser has uses of its own for the keys: Esc closes a dialog or a popover, which would
 * take away the very thing being inspected.
 */
function consume(event: Event): void {
  event.preventDefault();
  event.stopImmediatePropagation();
}

/** In a disabled control. A disabled fieldset only counts through the controls it holds. */
function isDisabled(el: Element): boolean {
  for (let node: Element | null = el; node; node = parentOf(node)) {
    if (bare(node).matches(':disabled:not(fieldset)')) return true;
  }
  return false;
}

function describeError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

function stateOf(el: Element): string {
  const styles: string[] = [];
  for (let node: Element | null = el; node; node = parentOf(node)) {
    styles.push(bare(node).getAttribute('style') ?? '', String(bare(node).getAttribute(IGNORE_ATTRIBUTE)));
  }
  return `${bare(el).matches(':hover')}|${bare(el).matches(':focus')}|${styles.join('\n')}`;
}

/** The focused element, looking inside open shadow roots rather than stopping at the host. */
function deepActiveElement(): Element | null {
  let active = document.activeElement;
  for (let inner = active; inner; inner = bare(inner).shadowRoot?.activeElement ?? null) active = inner;
  return active;
}

declare global {
  interface Window {
    __xray?: Xray;
  }
}

/** Cmd is the primary modifier on Apple platforms, Ctrl everywhere else. */
const IS_APPLE = /mac|iphone|ipad|ipod/i.test(
  (navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.userAgent,
);

/** Which media queries match is baked in at collection, so a system theme change invalidates it. */
const COLOUR_SCHEME = matchMedia('(prefers-color-scheme: dark)');

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLElement && isContentEditable(target)) return true;
  return /^(input|textarea|select)$/i.test(bare(target).tagName);
}

/**
 * Double-tap detection for bindings like `shift shift`.
 *
 * The sequence only counts when the key is tapped alone: pressing shift and then
 * a letter resets it, so holding shift to type capitals never triggers anything.
 */
class TapTracker {
  private last = 0;
  private lastKey: string | null = null;

  constructor(private windowMs = 400) {}

  /** Returns the chord that just completed a double tap, if any. */
  test(event: KeyboardEvent, chords: Chord[]): Chord | null {
    const taps = chords.filter((c) => c.tapTwice);
    if (!taps.length) return null;

    const match = taps.find((c) => c.tapTwice === event.key);
    if (!match) {
      this.lastKey = null; // any other key breaks the sequence
      return null;
    }
    if (event.repeat) return null;

    const now = event.timeStamp || Date.now();
    const isSecond = this.lastKey === event.key && now - this.last <= this.windowMs;
    this.last = now;
    this.lastKey = isSecond ? null : event.key;
    return isSecond ? match : null;
  }
}

/** Fill in defaults and parse any bindings that arrived as strings. */
function resolve(options: ClientConfig): RuntimeConfig {
  return {
    axes: options.axes ?? null,
    hotkeys: (options.hotkeys ?? ['mod+shift+x']).map((h) => (typeof h === 'string' ? parseHotkey(h) : h)),
    lengthTolerance: options.lengthTolerance ?? 1,
    colorTolerance: options.colorTolerance ?? 0.02,
    axisMinTokens: options.axisMinTokens ?? AXIS_MIN_TOKENS,
    ignore: options.ignore ?? [],
  };
}

export function start(input: ClientConfig = {}): Xray {
  const options = resolve(input);
  const xray = new Xray(options);
  window.__xray = xray;
  const taps = new TapTracker();

  window.addEventListener(
    'keydown',
    (event) => {
      const tapped = taps.test(event, options.hotkeys);
      const chord = tapped ?? options.hotkeys.find((c) => matchesChord(event, c, IS_APPLE));
      if (!chord) return;
      // Do not hijack a keystroke someone is typing into a field. Once the
      // overlay is up it owns input anyway, so the binding still gets you out.
      if (!xray.active && isEditable(event.target)) return;
      if (shouldPreventDefault(chord)) event.preventDefault();
      event.stopImmediatePropagation();
      xray.toggle();
    },
    true,
  );

  const shown = options.hotkeys.length
    ? options.hotkeys.map((c) => formatHotkey(c, IS_APPLE)).join(' or ')
    : '__xray.start()';
  console.info(`[xray] ready. ${shown} to inspect, __xray.diagnose() if something looks wrong.`);
  return xray;
}
